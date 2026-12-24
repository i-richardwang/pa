import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { useState } from "react";
import { agentHarness, answered, asked, cardOf, sessionOf } from "../../../tests/agent_harness";
import { AppClientError } from "#/lib/errors";
import type { AgentCopilot } from "#/shared/agent/copilot_context";
import type { StudioSearch } from "./studio_model";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let modules: typeof import("./StudioPage") &
  typeof import("#/shared/agent/copilot_context") &
  typeof import("../../../tests/shell_chrome");
let copilot: AgentCopilot;
let address: StudioSearch;
let follow: (search: StudioSearch) => Promise<void>;

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./StudioPage")),
    ...(await import("#/shared/agent/copilot_context")),
    ...(await import("../../../tests/shell_chrome")),
  };
});
afterEach(() => harness.reset());
afterAll(() => harness.close());

function Studio({ initial, visited }: { initial: StudioSearch; visited: string[] }) {
  const [search, setSearch] = useState(initial);
  copilot = modules.useAgentCopilot();
  address = search;
  follow = (next) => harness.rtl.act(async () => setSearch(next));
  return (
    <modules.ShellChrome>
      <modules.StudioPage
        onNavigate={(href) => visited.push(href)}
        onSearchChange={setSearch}
        search={search}
      />
    </modules.ShellChrome>
  );
}

async function openStudio(initial: StudioSearch, enabled = true) {
  harness.server.answers.getStudioContextFn = () => ({ agent_enabled: enabled });
  harness.server.answers.getCardFn ??= ({ run_id }: { run_id: string }) => cardOf(run_id);
  const visited: string[] = [];
  const page = await harness.mount(<Studio initial={initial} visited={visited} />, enabled);
  const focus = () =>
    page.view.queryByRole("region", { name: "AI 对话" })
      ? "brief"
      : page.view.queryByRole("region", { name: "探索结果" })
        ? "inspect"
        : undefined;
  /** The cards of the workspace by group, from whichever menu of the title bar lists them. */
  const ledger = async (trigger: string | RegExp) => {
    await page.press(trigger);
    return [...document.querySelectorAll('[data-slot="popup-section"]')].map((group) => [
      group.querySelector('[data-slot="popup-group-label"]')?.textContent,
      ...[...group.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent),
    ]);
  };
  const choose = (name: string | RegExp) => page.click(page.view.getByRole("menuitem", { name }));
  return { ...page, visited, focus, ledger, choose };
}

const conversation = () => sessionOf("s1", [asked(1, "人数如何"), answered(2, [cardOf("run_a")])]);

test("地址只有会话时读简报，指明卡片时进入精调，两者之间可来回切换", async () => {
  harness.server.sessions = [conversation()];
  const { focus, press, view, ledger, choose } = await openStudio({ session: "s1" });
  expect(focus()).toBe("brief");
  expect(view.getByRole("region", { name: "卡片 · 卡片 run_a" })).toBeTruthy();

  await press("调整");
  expect(focus()).toBe("inspect");
  expect(address).toEqual({ session: "s1", run: "run_a" });
  await press("返回对话");
  expect(focus()).toBe("brief");
  expect(address).toEqual({ session: "s1" });
  expect(await ledger("用到的卡片（1）")).toEqual([["对话引用", "卡片 run_a2026年11月"]]);
  await choose(/卡片 run_a/);
  expect(address).toEqual({ session: "s1", run: "run_a" });
  // The conversation already opened its card, so nothing was fetched again.
  expect(harness.called("getCardFn")).toEqual([]);
});

test("返回简报后卡片不再是当前页面，此后的提问不带上它；再次精调时恢复", async () => {
  harness.server.sessions = [conversation()];
  harness.server.receipt = { session_id: "s1", title: "", turn_id: 4, status: "running" };
  const { press, type, view, choose } = await openStudio({ session: "s1", run: "run_b" });
  expect(copilot.page).toMatchObject({ label: "卡片「卡片 run_b」", run_id: "run_b" });
  await press("返回对话");
  expect(copilot.page).toBeUndefined();
  expect(document.body.textContent).not.toContain("当前页面");
  await press(/^用到的卡片/);
  await choose(/卡片 run_b/);
  expect(copilot.page?.run_id).toBe("run_b");
  await press("返回对话");
  await type(view.getByRole("textbox", { name: "向 AI 助手提问" }), "另一个问题");
  await press("发送");
  expect(harness.server.started).toHaveLength(1);
  expect(harness.server.started[0]).not.toHaveProperty("context");
});

test("精调产生的新运行并入账本，回答中的卡片保持不变", async () => {
  harness.server.sessions = [conversation()];
  harness.server.answers.rerunCardFn = () => cardOf("run_tuned");
  const turn = harness.server.sessions[0]!.turns[1]!;
  turn.followups = [
    { kind: "compare_to", compare_to: "yoy", run_id: "run_a", label: "看同比", prompt: "同比如何" },
  ];
  const { press, ledger, view } = await openStudio({ session: "s1" });
  await press("只看卡片：看同比");
  expect(harness.called("rerunCardFn")).toEqual([{ run_id: "run_a", compare_to: "yoy" }]);
  expect(address).toEqual({ session: "s1", run: "run_tuned" });
  expect(await ledger("卡片 run_tuned")).toEqual([
    ["对话引用", "卡片 run_a"],
    ["手动打开", "卡片 run_tuned2026年11月"],
  ]);
  await press("返回对话");
  expect(view.getByRole("region", { name: "卡片 · 卡片 run_a" })).toBeTruthy();
});

test("从卡片请 AI 调整：带上这张卡片回到简报并可直接输入，发送后上下文只用一次", async () => {
  harness.server.sessions = [conversation()];
  harness.server.receipt = { session_id: "s1", title: "", turn_id: 4, status: "running" };
  const { press, focus, view, type } = await openStudio({ session: "s1", run: "run_b" });
  expect(focus()).toBe("inspect");
  await press(/让 AI 调整/);
  expect(focus()).toBe("brief");
  const input = view.getByRole("textbox", { name: "向 AI 助手提问" });
  expect(document.activeElement).toBe(input);
  expect(copilot.handoff?.run_id).toBe("run_b");
  await type(input, "按职级拆分");
  await press("发送");
  expect(harness.server.started).toMatchObject([
    { session_id: "s1", message: "按职级拆分", handoff: { run_id: "run_b" } },
  ]);
  expect(copilot.handoff).toBeUndefined();
});

test("会话与地址互相跟随：新会话写入地址，外部地址切换会话，只指明卡片的地址保留会话", async () => {
  harness.server.sessions = [conversation(), sessionOf("s2", [asked(5, "另一段")])];
  const { focus, view, press } = await openStudio({});
  expect(focus()).toBe("brief");
  await harness.rtl.act(async () => copilot.selectSession("s1"));
  expect(address).toEqual({ session: "s1" });
  await follow({ session: "s2" });
  expect(copilot.sessionId).toBe("s2");
  await follow({ run: "run_b" });
  expect(address).toEqual({ run: "run_b", session: "s2" });
  await press("新对话");
  expect(copilot.sessionId).toBeUndefined();
  expect(address).toEqual({});
  expect(view.getByRole("heading", { level: 1 }).textContent).toBe("新对话");
});

test("快捷键要求输入框时从精调回到简报", async () => {
  const { focus, view } = await openStudio({ run: "run_b" });
  expect(focus()).toBe("inspect");
  await harness.rtl.act(async () => copilot.focusComposer());
  expect(focus()).toBe("brief");
  expect(document.activeElement).toBe(view.getByRole("textbox", { name: "向 AI 助手提问" }));
});

test("地址里的卡片或对话已不存在时说明原因并给出去处，提问则开始新对话", async () => {
  const gone = (what: string) => {
    throw new AppClientError({ code: "NOT_FOUND", message: `${what}不存在` });
  };
  harness.server.answers.getCardFn = () => gone("分析结果");
  const card = await openStudio({ run: "run_gone" });
  expect(card.view.getByRole("alert").textContent).toContain("找不到这张卡片");
  await card.press("打开指标目录");
  expect(card.view.getByRole("region", { name: "指标目录" })).toBeTruthy();
  await harness.reset();

  harness.server.answers.getAgentSessionFn = () => gone("会话");
  harness.server.receipt = { session_id: "s2", title: "", turn_id: 4, status: "running" };
  const { view, press, type } = await openStudio({ session: "s_gone" });
  expect(view.getByRole("alert").textContent).toContain("找不到这段对话");
  expect(view.queryByRole("button", { name: "对话操作" })).toBeNull();
  await type(view.getByRole("textbox", { name: "向 AI 助手提问" }), "上海有多少人");
  await press("发送");
  expect(harness.server.started[0]).not.toHaveProperty("session_id");
  expect(copilot.sessionId).toBe("s2");
});

test("存为视图带上当时选定的展示方式；没选过则由结果决定", async () => {
  harness.server.answers.saveArtifactFn = () => ({ title: "视图" });
  const { press, view } = await openStudio({ run: "run_a" }, false);
  const save = async () => {
    await press("存为视图");
    const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
    await harness.rtl.act(async () => {
      harness.rtl.fireEvent.click(dialog.getByRole("button", { name: "存为视图" }));
    });
    return (harness.called("saveArtifactFn").at(-1) as { presentation?: object }).presentation;
  };
  expect(await save()).toBeUndefined();
  await press("图表");
  expect(await save()).toEqual({ default_view: "chart" });
  await press("表格");
  expect(await save()).toEqual({ default_view: "table" });
});

test("有不止一张卡片时可在它们之间后退、前进", async () => {
  harness.server.sessions = [conversation()];
  const { press, view } = await openStudio({ session: "s1", run: "run_b" });
  expect(view.queryByRole("button", { name: "后退" })).toBeNull();
  await harness.rtl.act(async () => copilot.focusComposer());
  await press("调整");
  expect(address.run).toBe("run_a");
  await press("后退");
  expect(address.run).toBe("run_b");
  expect((view.getByRole("button", { name: "后退" }) as HTMLButtonElement).disabled).toBe(true);
  await press("前进");
  expect(address.run).toBe("run_a");
});

test("目录在侧边打开：勾选在收起后保留，组合查看后目录收起并打开卡片", async () => {
  harness.server.answers.listCertifiedUnitsFn = () => [
    { id: "headcount", title: "在职人数", domain: "人员规模" },
    { id: "leave_rate", title: "离职率", domain: "人员流动" },
  ];
  harness.server.answers.queryCardFn = () => ({ payload: cardOf("run_both"), pins: null });
  const { press, view, click, focus } = await openStudio({});
  await press("指标目录");
  await click(view.getByRole("tab", { name: "指标" }));
  await click(view.getByRole("checkbox", { name: "勾选组合指标 在职人数" }));
  await press("关闭");
  await press("指标目录");
  await click(view.getByRole("checkbox", { name: "勾选组合指标 离职率" }));
  await press("组合查看（2 项）");
  expect(address).toEqual({ metrics: "headcount,leave_rate" });
  expect(view.queryByRole("region", { name: "指标目录" })).toBeNull();
  expect(focus()).toBe("inspect");
});

test("未配置内置 AI 时只有目录与卡片，没有对话入口", async () => {
  const { focus, view, press } = await openStudio({ run: "run_b" }, false);
  expect(focus()).toBe("inspect");
  for (const name of ["返回对话", "新对话", "对话操作", /让 AI 调整/])
    expect(view.queryByRole("button", { name })).toBeNull();
  await press("返回目录");
  expect(address).toEqual({});
  expect(view.getByRole("region", { name: "指标目录" })).toBeTruthy();
  expect(view.queryByRole("textbox", { name: "向 AI 助手提问" })).toBeNull();
});
