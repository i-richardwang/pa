import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { useState } from "react";
import { agentHarness, answered, asked, cardOf, sessionOf } from "../../../tests/agent_harness";
import type { AgentCopilot } from "#/shared/agent/copilot_context";
import type { StudioSearch } from "./studio_model";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let modules: typeof import("./StudioPage") & typeof import("#/shared/agent/copilot_context");
let copilot: AgentCopilot;
let address: StudioSearch;
let follow: (search: StudioSearch) => Promise<void>;

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./StudioPage")),
    ...(await import("#/shared/agent/copilot_context")),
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
    <modules.StudioPage
      onNavigate={(href) => visited.push(href)}
      onSearchChange={setSearch}
      search={search}
    />
  );
}

async function openStudio(initial: StudioSearch, enabled = true) {
  harness.server.answers.getStudioContextFn = () => ({ agent_enabled: enabled });
  harness.server.answers.getCardFn = ({ run_id }: { run_id: string }) => cardOf(run_id);
  const visited: string[] = [];
  const page = await harness.mount(<Studio initial={initial} visited={visited} />, enabled);
  const focus = () =>
    page.view.queryByRole("region", { name: "AI 对话" })
      ? "brief"
      : page.view.queryByRole("region", { name: "探索结果" })
        ? "inspect"
        : undefined;
  const ledger = () =>
    harness.rtl
      .within(page.view.getByRole("region", { name: "证据与运行账本" }))
      .queryAllByRole("button")
      .map((row) => row.textContent);
  return { ...page, visited, focus, ledger };
}

const conversation = () => sessionOf("s1", [asked(1, "人数如何"), answered(2, [cardOf("run_a")])]);

test("地址只有会话时读简报，指明卡片时进入精调，两者之间可来回切换", async () => {
  harness.server.sessions = [conversation()];
  const { focus, press, view } = await openStudio({ session: "s1" });
  expect(focus()).toBe("brief");
  expect(view.getByRole("region", { name: "证据 E1 · 卡片 run_a" })).toBeTruthy();

  await press("在探索中精调");
  expect(focus()).toBe("inspect");
  expect(address).toEqual({ session: "s1", run: "run_a" });
  await press("返回简报");
  expect(focus()).toBe("brief");
  expect(address).toEqual({ session: "s1" });
  await press("查看卡片");
  expect(address).toEqual({ session: "s1", run: "run_a" });
  // The evidence came with its card, so nothing was fetched again.
  expect(harness.called("getCardFn")).toEqual([]);
});

test("返回简报后卡片不再是当前页面，此后的提问不带上它；再次精调时恢复", async () => {
  harness.server.sessions = [conversation()];
  harness.server.receipt = { session_id: "s1", title: "", turn_id: 4, status: "running" };
  const { press, type, view } = await openStudio({ session: "s1", run: "run_b" });
  expect(copilot.page).toMatchObject({ label: "卡片「卡片 run_b」", run_id: "run_b" });
  await press("返回简报");
  expect(copilot.page).toBeUndefined();
  expect(document.body.textContent).not.toContain("当前页面");
  await press("查看卡片");
  expect(copilot.page?.run_id).toBe("run_b");
  await press("返回简报");
  await type(view.getByRole("textbox", { name: "向 AI 助手提问" }), "另一个问题");
  await press("发送");
  expect(harness.server.started).toHaveLength(1);
  expect(harness.server.started[0]).not.toHaveProperty("context");
});

test("精调产生的新运行并入账本，简报中的证据保持不变", async () => {
  harness.server.sessions = [conversation()];
  harness.server.answers.rerunCardFn = () => cardOf("run_tuned");
  const turn = harness.server.sessions[0]!.turns[1]!;
  turn.followups = [
    { kind: "compare_to", compare_to: "yoy", run_id: "run_a", label: "看同比", prompt: "同比如何" },
  ];
  const { press, ledger, view } = await openStudio({ session: "s1" });
  expect(ledger()).toEqual(["卡片 run_aE1"]);
  await press("直接重算：看同比");
  expect(harness.called("rerunCardFn")).toEqual([{ run_id: "run_a", compare_to: "yoy" }]);
  expect(address).toEqual({ session: "s1", run: "run_tuned" });
  expect(ledger()).toEqual(["卡片 run_tuned2026-11手动", "卡片 run_aE1"]);
  await press("返回简报");
  expect(view.getByRole("region", { name: "证据 E1 · 卡片 run_a" })).toBeTruthy();
});

test("从卡片请 AI 调整：带上这张卡片回到简报并可直接输入，发送后上下文只用一次", async () => {
  harness.server.sessions = [conversation()];
  harness.server.receipt = { session_id: "s1", title: "", turn_id: 4, status: "running" };
  const { press, focus, view, type } = await openStudio({ session: "s1", run: "run_b" });
  expect(focus()).toBe("inspect");
  await press(/让 AI 助手调整/);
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

test("未配置内置 AI 时只有目录与卡片，没有对话入口", async () => {
  const { focus, view } = await openStudio({ run: "run_b" }, false);
  expect(focus()).toBe("inspect");
  expect(view.getByRole("region", { name: "指标与视图目录" })).toBeTruthy();
  for (const name of ["返回简报", "AI 对话", "新对话"])
    expect(view.queryByRole("button", { name })).toBeNull();
  expect(view.queryByRole("tab", { name: "会话与账本" })).toBeNull();
});
