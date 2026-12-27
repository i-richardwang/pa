import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { StrictMode, useState } from "react";
import { agentHarness, answered, asked, cardOf, sessionOf } from "../../../tests/agent_harness";
import { countOf } from "../../../tests/definitions";
import { AppClientError } from "#/lib/errors";
import type { AgentCopilot } from "#/shared/agent/copilot_context";
import type { StudioSearch } from "./studio_model";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let modules: typeof import("./StudioPage") &
  typeof import("#/shared/agent/copilot_context") &
  typeof import("#/shared/agent/GlobalCopilotDrawer") &
  typeof import("../../../tests/shell_chrome");
let copilot: AgentCopilot;
let address: StudioSearch;
let follow: (search: StudioSearch) => Promise<void>;

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./StudioPage")),
    ...(await import("#/shared/agent/copilot_context")),
    ...(await import("#/shared/agent/GlobalCopilotDrawer")),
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
        onSearchChange={(update) => setSearch(update)}
        search={search}
      />
    </modules.ShellChrome>
  );
}

async function openStudio(initial: StudioSearch, enabled = true, strict = false) {
  harness.server.answers.getStudioContextFn = () => ({ agent_enabled: enabled });
  harness.server.answers.getCardFn ??= ({ run_id }: { run_id: string }) => cardOf(run_id);
  const visited: string[] = [];
  const studio = <Studio initial={initial} visited={visited} />;
  const page = await harness.mount(strict ? <StrictMode>{studio}</StrictMode> : studio, enabled);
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
  const press = async (name: string | RegExp) => {
    if (name === "存为视图" || name === "添加到看板" || name === "显示差值") {
      await page.press(name === "显示差值" ? "显示方式" : "更多操作");
      return choose(name);
    }
    return page.press(name);
  };
  return { ...page, press, visited, focus, ledger, choose };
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
  expect(await ledger("切换卡片，当前为卡片 run_tuned")).toEqual([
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
  const reads = harness.called("listPersonalMetricsFn").length;
  const save = async () => {
    await press("存为视图");
    const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
    await harness.rtl.act(async () => {
      harness.rtl.fireEvent.click(dialog.getByRole("button", { name: "存为视图" }));
    });
    return (harness.called("saveArtifactFn").at(-1) as { presentation?: object }).presentation;
  };
  expect(await save()).toBeUndefined();
  expect(harness.called("listPersonalMetricsFn")).toHaveLength(reads + 1);
  await press("显示方式");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("menuitemradio", { name: "组合图" }));
  });
  expect(await save()).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate" }],
    },
  });
  await press("显示方式");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("menuitemradio", { name: "表格" }));
  });
  expect(await save()).toEqual({ default_view: "table" });
});

test("对比差值卡片存为视图时在弹窗内展示单侧保存选项并提交所选单侧声明，绝不提交 rank(delta)", async () => {
  const baseCard = cardOf("run_delta");
  const deltaCard = {
    ...baseCard,
    columns: [
      {
        key: "org",
        title: "组织",
        role: "dimension" as const,
        scalar: "string" as const,
        suppressible: false,
      },
      {
        key: "headcount",
        title: "在职人数",
        role: "measure" as const,
        scalar: "number" as const,
        quantity: "stock" as const,
        suppressible: true,
      },
    ],
    rows: [
      { org: { value: "研发" }, headcount: { value: 120 } },
      { org: { value: "运营" }, headcount: { value: 80 } },
    ],
    meta: { ...baseCard.meta, clock_points: ["2026-11"] },
    view_spec: {
      ...baseCard.view_spec,
      presentation: {
        default_view: "chart" as const,
        plot: {
          kind: "series" as const,
          layers: [{ measure: "headcount", mark: "line" as const }],
        },
      },
    },
    comparison: {
      kind: "yoy" as const,
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref_1",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [
        {
          current: { key: "headcount", title: "在职人数" },
          reference: { key: "headcount", title: "在职人数" },
        },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock" as const,
          key_values: { org: "研发" },
          current_value: 120,
          reference_value: 100,
          diff: 20,
          pct_change: 0.2,
        },
        {
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock" as const,
          key_values: { org: "运营" },
          current_value: 80,
          reference_value: 90,
          diff: -10,
          pct_change: -10 / 90,
        },
      ],
    },
  };
  harness.server.answers.getCardFn = () => deltaCard;
  harness.server.answers.saveArtifactFn = () => ({ title: "视图" });
  const { press, view } = await openStudio({ run: "run_delta" }, false);

  await press("显示差值");
  await press("存为视图");
  const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  expect(dialog.getByText(/目标视图不支持当前差值排行/)).toBeTruthy();
  // 选择「折线图」保留底层单侧折线保存
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("radio", { name: "折线图" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("button", { name: "存为视图" }));
  });
  expect(
    (harness.called("saveArtifactFn").at(-1) as { presentation?: object }).presentation,
  ).toEqual({
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
  });

  // P2-3：打开差值保存弹窗后在高级设置里改选「近 3 月」，「当前值排行」自动移除且默认切换为合法「折线图」
  await press("存为视图");
  const dlg2 = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  expect(dlg2.getByRole("radio", { name: "当前值排行" })).toBeTruthy();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg2.getByRole("button", { name: "分别设置口径、数据和月份" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg2.getByRole("radio", { name: "近 3 月" }));
  });
  expect(dlg2.queryByRole("radio", { name: "当前值排行" })).toBeNull();
  expect(dlg2.getByRole("radio", { name: "折线图" }).getAttribute("aria-checked")).toBe("true");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg2.getByRole("button", { name: "存为视图" }));
  });
  expect(harness.called("saveArtifactFn").at(-1)).toMatchObject({
    run_id: "run_delta",
    clock_mode: "relative",
    relative_clock: { kind: "trailing", count: 3, unit: "month" },
    presentation: {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
    },
  });
});

test("保存视图与添加到看板弹窗严格绑定发起运行，导航切换卡片时立即关闭且绝不提交新卡片", async () => {
  const cardA = cardOf("run_a");
  const cardB = cardOf("run_b");
  harness.server.answers.getCardFn = ({ run_id }: { run_id: string }) =>
    run_id === "run_a" ? cardA : cardB;
  harness.server.answers.listBoardsFn = () => [
    {
      id: "b1",
      title: "经营看板",
      preset: "dashboard",
      visibility: "private",
      owner: "self",
      archived: false,
      revision: 1,
    },
  ];
  const { press, view } = await openStudio({ run: "run_a" }, false);

  // 1. 存为视图弹窗打开期间地址切到 run_b：立即关闭，回到 run_a 也不会陈旧重开
  await press("存为视图");
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  await follow({ run: "run_b" });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();
  expect(harness.called("saveArtifactFn")).toHaveLength(0);
  await follow({ run: "run_a" });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();

  // 2. 添加到看板弹窗打开期间地址切到 run_b：同样立即关闭，绝不提交 run_b
  await press("添加到看板");
  expect(view.queryByRole("dialog", { name: "添加到看板" })).not.toBeNull();
  await follow({ run: "run_b" });
  expect(view.queryByRole("dialog", { name: "添加到看板" })).toBeNull();
  expect(harness.called("pinRunFn")).toHaveLength(0);
});

test("有不止一张卡片时可在它们之间后退、前进", async () => {
  harness.server.sessions = [conversation()];
  const { press, view } = await openStudio({ session: "s1", run: "run_b" });
  expect(view.queryByRole("button", { name: "后退" })).toBeNull();
  await harness.rtl.act(async () => copilot.focusComposer());
  await press("调整");
  expect(address.run).toBe("run_a");
  const stage = () => view.getByRole("region", { name: "探索结果" });
  stage().scrollTop = 400;
  await press("后退");
  expect(address.run).toBe("run_b");
  expect(stage().scrollTop).toBe(0);
  expect(view.getByRole("button", { name: "后退" }).getAttribute("aria-disabled")).toBe("true");
  await press("后退");
  expect(address.run).toBe("run_b");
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

test("首页可继续最近的对话，保留正在写的问题", async () => {
  harness.server.sessions = [conversation(), sessionOf("s2", [asked(5, "另一段")])];
  const { view, press, type } = await openStudio({});
  await type(view.getByRole("textbox", { name: "向 AI 助手提问" }), "查看近半年变化");
  await press("继续分析：对话 s1");
  expect(address).toEqual({ session: "s1" });
  expect(copilot.draft).toBe("查看近半年变化");
  expect(view.queryByRole("button", { name: /^继续分析：/ })).toBeNull();
});

test("无 AI 时从结果返回目录仍保留搜索条件", async () => {
  harness.server.answers.listOfficialViewsFn = () => [
    { id: "v1", title: "人员结构" },
    { id: "v2", title: "人员流动" },
  ];
  harness.server.answers.queryCardFn = () => ({ payload: cardOf("run_view"), pins: null });
  const { view, press, type } = await openStudio({}, false);
  const search = () => view.getByRole("searchbox", { name: "搜索视图或指标" }) as HTMLInputElement;
  await type(search(), "流动");
  await press("人员流动");
  await press("返回目录");
  expect(search().value).toBe("流动");
  expect(view.queryByRole("button", { name: "人员结构" })).toBeNull();
});

test("从官方视图返回探索时，草稿和焦点回到提问框", async () => {
  harness.server.answers.listOfficialViewsFn = () => [{ id: "v1", title: "人员结构" }];
  harness.server.answers.queryCardFn = () => ({ payload: cardOf("run_view"), pins: null });
  const { view, press, type } = await openStudio({});
  const composer = () =>
    view.getByRole("textbox", { name: "向 AI 助手提问" }) as HTMLTextAreaElement;
  await type(composer(), "查看近半年变化");
  await press("浏览官方视图");
  await press("人员结构");
  await press("返回探索");
  expect(composer().value).toBe("查看近半年变化");
  expect(document.activeElement).toBe(composer());
});

test("首屏不重复平铺视图，浏览时打开完整目录且保留草稿", async () => {
  harness.server.answers.listOfficialViewsFn = () =>
    Array.from({ length: 8 }, (_, index) => ({ id: `v_${index}`, title: `人员视图 ${index}` }));
  const { view, press, type } = await openStudio({});
  const composer = view.getByRole("textbox", { name: "向 AI 助手提问" }) as HTMLTextAreaElement;
  await type(composer, "查看近半年变化");
  const preview = harness.rtl.within(view.getByRole("region", { name: "官方视图" }));
  expect(preview.queryByRole("button", { name: /^人员视图/ })).toBeNull();
  await press("浏览官方视图");
  const catalog = harness.rtl.within(view.getByRole("region", { name: "指标目录" }));
  expect(catalog.getAllByRole("button", { name: /^人员视图/ })).toHaveLength(8);
  await press("关闭");
  expect(composer.value).toBe("查看近半年变化");
});

test("目录只在失败的页签报错，重试后在原处恢复列表", async () => {
  harness.server.answers.listOfficialViewsFn = () => [{ id: "v1", title: "人员结构" }];
  harness.server.answers.listCertifiedUnitsFn = () => {
    throw new Error("指标读取失败");
  };
  const { view, click, press } = await openStudio({}, false);
  expect(view.getByRole("button", { name: "人员结构" })).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
  await click(view.getByRole("tab", { name: "指标" }));
  expect(view.getByRole("alert").textContent).toContain("指标读取失败");
  expect(view.queryByText("还没有指标")).toBeNull();
  harness.server.answers.listCertifiedUnitsFn = () => [{ id: "headcount", title: "在职人数" }];
  await press("重试");
  expect(view.getByRole("button", { name: "在职人数" })).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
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

test("CardVisit 统一同 run_id 多次访问的下钻路径与在途请求取消：后退恢复原筛选，菜单切到同 run_id 立即作废旧请求", async () => {
  const dims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "department_name", title: "部门", scalar: "string" as const, groupable: true },
  ];
  const hierarchies = [
    { id: "org", title: "组织架构", levels: ["organization_name", "department_name"] },
  ];
  const inFilters = [{ column: "organization_name", op: "in" as const, values: ["甲", "乙"] }];
  const makeCard = (
    runId: string,
    groupBy: string[],
    filters: { column: string; op: "in" | "eq"; value?: string; values?: string[] }[],
    rows: Record<string, { value: string | number }>[],
  ) =>
    cardOf(runId, {
      title: `卡片 ${runId}`,
      view_spec: {
        id: "view_00000000",
        title: `卡片 ${runId}`,
        space: "official",
        group_by: groupBy,
        filters: filters as never,
        metrics: [{ unit_id: "headcount", version: "1" }],
        presentation: { default_view: "table" },
      },
      columns: [
        ...groupBy.map((key) => ({
          key,
          title: dims.find((d) => d.key === key)!.title,
          scalar: "string" as const,
          role: "dimension" as const,
          suppressible: false,
        })),
        {
          key: "headcount",
          title: "在职人数",
          scalar: "number",
          role: "measure",
          quantity: "stock",
          suppressible: true,
        },
      ],
      rows,
      reading: (() => {
        const def = countOf("在职人数", "员工快照", "headcount");
        return {
          ...def,
          uses: {
            headcount: {
              fp: def.fp,
              key: "headcount",
              site: { step: "headcount", title: "在职人数" },
              unit_id: "headcount",
              measure_key: "headcount",
              title: "在职人数",
              version: "1",
              status: "certified" as const,
              by: groupBy.map((column) => ({
                column,
                title: dims.find((d) => d.key === column)!.title,
              })),
              grouping: { value: groupBy },
              bound_args: {},
              reading: def,
            },
          },
        };
      })(),
      controls: {
        dimensions: dims,
        hierarchies,
        org_hierarchy: ["organization_name", "department_name"],
        membership_only: false,
      },
    });

  const cardIn = makeCard("run_in", ["organization_name"], inFilters, [
    { organization_name: { value: "甲" }, headcount: { value: 120 } },
    { organization_name: { value: "乙" }, headcount: { value: 80 } },
  ]);
  const cardAll = makeCard(
    "run_all",
    ["organization_name"],
    [],
    [
      { organization_name: { value: "甲" }, headcount: { value: 120 } },
      { organization_name: { value: "乙" }, headcount: { value: 80 } },
      { organization_name: { value: "丙" }, headcount: { value: 50 } },
    ],
  );
  // Content-addressed deduplication: BOTH drill paths receive the exact same run_id and JS object.
  const sharedDedupR = makeCard(
    "run_dedup_R",
    ["department_name"],
    [{ column: "organization_name", op: "eq", value: "甲" }],
    [{ department_name: { value: "研发一部" }, headcount: { value: 120 } }],
  );

  harness.server.answers.getCardFn = ({ run_id }: { run_id: string }) =>
    run_id === "run_in" ? cardIn : cardAll;

  let pendingBackResolve: ((value: unknown) => void) | undefined;
  let holdNextBack = false;
  harness.server.answers.rerunCardFn = (input: { group_by?: string[]; filters?: unknown[] }) => {
    if (holdNextBack) {
      holdNextBack = false;
      return new Promise((resolve) => {
        pendingBackResolve = resolve;
      });
    }
    if (input.group_by?.[0] === "department_name") return sharedDedupR;
    if ((input.filters?.length ?? 0) === 0) return cardAll;
    return cardIn;
  };

  const { view, press, choose } = await openStudio({ run: "run_in" });
  const drillCell = (name: string) =>
    harness.rtl.act(async () => {
      const table = document.querySelector('[data-stage="table"]') as HTMLElement;
      const btn = Array.from(table.querySelectorAll("button")).find((b) =>
        b.textContent?.includes(name),
      )!;
      harness.rtl.fireEvent.click(btn);
    });

  // 1. Drill from `in [甲, 乙]` -> run_dedup_R (Visit 1).
  await drillCell("甲");
  expect(address.run).toBe("run_dedup_R");

  // 2. Return to `run_in`, remove the `organization_name` filter -> `run_all`, drill again -> SAME run_dedup_R (Visit 2).
  await press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: inFilters,
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("button", { name: "移除筛选 事业部" }));
  });
  expect(address.run).toBe("run_all");
  await drillCell("甲");
  expect(address.run).toBe("run_dedup_R");

  // 3. Back x3 to Visit 1 (`run_dedup_R` with `in [甲, 乙]`): start returning (held in flight),
  //    then switch to Visit 2 (`run_dedup_R` with `[]`) via the card menu BEFORE the response arrives.
  await press("后退");
  await press("后退");
  await press("后退");
  expect(address.run).toBe("run_dedup_R");

  holdNextBack = true;
  await press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: inFilters,
  });
  // Switch via card ledger menu to latest stateless visit of `run_dedup_R` while Visit 1's request is still in flight.
  await press("切换卡片，当前为卡片 run_dedup_R");
  await choose(/卡片 run_dedup_R/);
  // Late response from Visit 1 resolves now — must be ignored and MUST NOT overwrite Visit 2.
  await harness.rtl.act(async () => {
    pendingBackResolve?.(cardIn);
  });
  expect(address.run).toBe("run_dedup_R");

  // 4. On Visit 2 (stateless `run_dedup_R`), clicking 返回事业部 sends `filters: []`, NOT Visit 1's `in [甲, 乙]`.
  await press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: [],
  });

  // 5. P2-1: history now holds an earlier stateless `run_dedup_R` (`[5]`), `run_all` (`[6]`);
  //    drill once more to append a later drilled `run_dedup_R` (`[7]`), step back to `[6]`, then
  //    open bare `run_dedup_R` via the menu -> must jump to `[5]` WITHOUT truncating forward history.
  await drillCell("甲");
  await press("后退");
  expect(address.run).toBe("run_all");
  expect(view.getByRole("button", { name: "前进" }).getAttribute("aria-disabled")).not.toBe("true");
  await press("切换卡片，当前为卡片 run_all");
  await choose(/卡片 run_dedup_R/);
  expect(address.run).toBe("run_dedup_R");
  expect(view.getByRole("button", { name: "前进" }).getAttribute("aria-disabled")).not.toBe("true");
});

test("全局 AI 抽屉只读，调整后在探索页下钻保留原 in 筛选，后续裸链接仍无状态（StrictMode）", async () => {
  const dims = [
    { key: "organization_name", title: "事业部", scalar: "string" as const, groupable: true },
    { key: "department_name", title: "部门", scalar: "string" as const, groupable: true },
  ];
  const hierarchies = [
    { id: "org", title: "组织架构", levels: ["organization_name", "department_name"] },
  ];
  const inFilters = [{ column: "organization_name", op: "in" as const, values: ["甲", "乙"] }];
  const makeDrillable = (
    runId: string,
    groupBy: string[],
    filters: { column: string; op: "in" | "eq"; value?: string; values?: string[] }[],
    rows: Record<string, { value: string | number }>[],
  ) => {
    const def = countOf("在职人数", "员工快照", "headcount");
    return cardOf(runId, {
      title: `卡片 ${runId}`,
      view_spec: {
        id: "view_00000000",
        title: `卡片 ${runId}`,
        space: "official",
        group_by: groupBy,
        filters: filters as never,
        metrics: [{ unit_id: "headcount", version: "1" }],
        presentation: { default_view: "table" },
      },
      columns: [
        ...groupBy.map((key) => ({
          key,
          title: dims.find((d) => d.key === key)!.title,
          scalar: "string" as const,
          role: "dimension" as const,
          suppressible: false,
        })),
        {
          key: "headcount",
          title: "在职人数",
          scalar: "number",
          role: "measure",
          quantity: "stock",
          suppressible: true,
        },
      ],
      rows,
      reading: {
        ...def,
        uses: {
          headcount: {
            key: "headcount",
            site: { step: "headcount", title: "在职人数" },
            unit_id: "headcount",
            measure_key: "headcount",
            title: "在职人数",
            version: "1",
            status: "certified",
            by: groupBy.map((column) => ({
              column,
              title: dims.find((d) => d.key === column)!.title,
            })),
            grouping: { value: groupBy },
            bound_args: {},
            reading: def,
          },
        },
      },
      controls: {
        dimensions: dims,
        hierarchies,
        org_hierarchy: ["organization_name", "department_name"],
        membership_only: false,
      },
    });
  };

  const exhibitCard = makeDrillable("run_drawer_0", ["organization_name"], inFilters, [
    { organization_name: { value: "甲" }, headcount: { value: 120 } },
    { organization_name: { value: "乙" }, headcount: { value: 80 } },
  ]);
  const drilledCard = makeDrillable(
    "run_drawer_R",
    ["department_name"],
    [{ column: "organization_name", op: "eq", value: "甲" }],
    [{ department_name: { value: "研发一部" }, headcount: { value: 120 } }],
  );

  const returnedCardB = makeDrillable("run_drawer_B", ["organization_name"], inFilters, [
    { organization_name: { value: "甲" }, headcount: { value: 120 } },
    { organization_name: { value: "乙" }, headcount: { value: 80 } },
  ]);
  const otherCardC = makeDrillable(
    "run_drawer_C",
    ["organization_name"],
    [],
    [{ organization_name: { value: "丙" }, headcount: { value: 50 } }],
  );

  harness.server.sessions = [sessionOf("s1", [asked(1, "人数"), answered(2, [exhibitCard])])];
  harness.server.answers.getStudioContextFn = () => ({ agent_enabled: true });
  harness.server.answers.getCardFn = ({ run_id }: { run_id: string }) => {
    if (run_id === "run_drawer_B") return returnedCardB;
    if (run_id === "run_drawer_C") return otherCardC;
    return drilledCard;
  };
  harness.server.answers.rerunCardFn = (input: { group_by?: string[] }) =>
    input.group_by?.[0] === "department_name" ? drilledCard : returnedCardB;

  let switchRoute!: (next: { page: "drawer" } | { page: "studio"; search: StudioSearch }) => void;
  function AppShellMock() {
    const [route, setRoute] = useState<
      { page: "drawer" } | { page: "studio"; search: StudioSearch }
    >({ page: "drawer" });
    switchRoute = (next) => harness.rtl.act(async () => setRoute(next));
    copilot = modules.useAgentCopilot();
    if (route.page === "drawer") {
      return (
        <modules.GlobalCopilotDrawer
          onNavigate={(href) => {
            const url = new URL(href, "http://localhost");
            setRoute({
              page: "studio",
              search: {
                ...(url.searchParams.get("session") && {
                  session: url.searchParams.get("session")!,
                }),
                ...(url.searchParams.get("run") && { run: url.searchParams.get("run")! }),
              },
            });
          }}
        />
      );
    }
    return (
      <StrictMode>
        <modules.ShellChrome>
          <modules.StudioPage
            onNavigate={() => {}}
            onSearchChange={(update) =>
              setRoute((curr) =>
                curr.page === "studio" ? { page: "studio", search: update(curr.search) } : curr,
              )
            }
            search={route.search}
          />
        </modules.ShellChrome>
      </StrictMode>
    );
  }

  const page = await harness.mount(<AppShellMock />, true);
  await harness.rtl.act(async () => {
    copilot.selectSession("s1");
    copilot.openCopilot();
  });
  const drawerCell = () => document.querySelector("[data-exhibit] tbody td:first-child")!;
  for (const expanded of [false, true]) {
    if (expanded) await page.press("放大查看：卡片 run_drawer_0");
    expect(drawerCell().textContent).toBe("甲");
    expect(drawerCell().querySelector("button")).toBeNull();
    await harness.rtl.act(async () => {
      harness.rtl.fireEvent.click(drawerCell());
    });
    expect(harness.called("rerunCardFn")).toEqual([]);
    expect(document.querySelector('[aria-label="查询控件"]')).toBeNull();
  }
  await page.press("在探索中打开");
  expect(copilot.page?.run_id).toBe("run_drawer_0");
  await harness.rtl.act(async () => {
    const table = document.querySelector('[data-stage="table"]') as HTMLElement;
    const btn = Array.from(table.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("甲"),
    )!;
    harness.rtl.fireEvent.click(btn);
  });
  expect(harness.called("getCardFn")).toEqual([]);

  // 1. Returning in Studio preserves the drawer's original `in [甲, 乙]` filter -> produces run_drawer_B.
  await page.press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: inFilters,
  });

  // Studio history and external address changes must both apply after the handoff.
  await switchRoute({ page: "studio", search: { session: "s1", run: "run_drawer_C" } });
  await page.press("后退");
  await page.press("后退");
  expect(copilot.page?.run_id).toBe("run_drawer_R");
  await switchRoute({ page: "studio", search: { session: "s1", run: "run_drawer_B" } });
  expect(copilot.page?.run_id).toBe("run_drawer_B");
  expect(harness.called("getCardFn").at(-1)).toEqual({ run_id: "run_drawer_B" });

  // 3. Keeping Studio mounted: navigate back to R, return to conversation (`返回对话`), then open
  //    bare `/studio?session=s1&run=run_drawer_R` -> must fetch stateless R (`filters: []`), NOT `in [甲, 乙]`.
  await page.press("后退");
  await page.press("返回对话");
  await switchRoute({ page: "studio", search: { session: "s1", run: "run_drawer_R" } });
  await page.press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: [],
  });

  // 4. Unmount Studio and re-open bare `/studio?run=run_drawer_R` -> still stateless (`filters: []`).
  await switchRoute({ page: "drawer" });
  await switchRoute({ page: "studio", search: { run: "run_drawer_R" } });
  await page.press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: [],
  });
});

test("S1 (P1-3) · 非连续双月折线图添加到动态看板显示单侧选项，切定稿汇报或固定快照则保留折线", async () => {
  const nonContiguous = cardOf("run_two_months", {
    columns: [
      {
        key: "__clock_label",
        title: "月份",
        role: "clock" as const,
        scalar: "string" as const,
        suppressible: false,
      },
      {
        key: "headcount",
        title: "在职人数",
        role: "measure" as const,
        scalar: "number" as const,
        quantity: "stock" as const,
        suppressible: true,
      },
    ],
    rows: [
      { __clock_label: { value: "2026-01" }, headcount: { value: 100 } },
      { __clock_label: { value: "2026-11" }, headcount: { value: 120 } },
    ],
    meta: { ...cardOf("run_two_months").meta, clock_points: ["2026-01", "2026-11"] },
    view_spec: {
      ...cardOf("run_two_months").view_spec,
      presentation: {
        default_view: "chart" as const,
        plot: {
          kind: "series" as const,
          layers: [{ measure: "headcount", mark: "line" as const }],
        },
      },
    },
  });
  harness.server.answers.getCardFn = () => nonContiguous;
  harness.server.answers.listBoardsFn = () => [
    {
      id: "b_dash",
      title: "经营动态看板",
      preset: "dashboard",
      visibility: "private",
      owner: "self",
      archived: false,
      revision: 1,
    },
    {
      id: "b_report",
      title: "月度定稿汇报",
      preset: "report",
      visibility: "private",
      owner: "self",
      archived: false,
      revision: 1,
    },
  ];
  harness.server.answers.pinRunFn = () => ({ id: "b_dash", title: "经营动态看板" });

  const { press, view } = await openStudio({ run: "run_two_months" }, false);
  const reads = harness.called("listPersonalMetricsFn").length;
  await press("添加到看板");
  const dialog = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  // 默认动态看板将非连续双月转为 latest（单时点），必须呈现「指标卡 / 表格」选项而非直接继承折线
  expect(dialog.getByRole("radio", { name: "指标卡" })).toBeTruthy();
  expect(dialog.getByRole("radio", { name: "表格" })).toBeTruthy();

  // 切到「固定不变」（快照）时原双月折线合法，选项收起且提交不覆盖 presentation（继承折线）
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("radio", { name: "固定不变" }));
  });
  expect(dialog.queryByRole("radio", { name: "指标卡" })).toBeNull();

  // 切回「随数据更新」并选「表格」提交
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("radio", { name: "随数据更新" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("radio", { name: "表格" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("button", { name: "添加" }));
  });
  expect(harness.called("listPersonalMetricsFn")).toHaveLength(reads + 1);
  expect(harness.called("pinRunFn").at(-1)).toMatchObject({
    artifact: {
      run_id: "run_two_months",
      clock_mode: "relative",
      relative_clock: { kind: "latest" },
      presentation: { default_view: "table" },
    },
  });
});

test("S5 · 真实服务端序列化错误（VALIDATION_ERROR + node_id: presentation）触发自动适配/表格恢复，且拒绝同弹窗在途重置竞态", async () => {
  // 严格匹配 server/src/kernel/errors.ts -> server/src/core/contracts.ts -> web/src/functions/errors.ts 真实传输格式
  const realPresentationWireError = (message: string) =>
    Object.assign(
      new Error(
        JSON.stringify({
          status: 422,
          error: {
            code: "VALIDATION_ERROR",
            message,
            diagnostics: [
              {
                code: "PARAM_INVALID",
                node_id: "presentation",
                message,
                suggestion: "请改用表格或自动适配",
                disposition: "ask_user",
              },
            ],
          },
        }),
      ),
      { status: 422 },
    );

  let saveCalls = 0;
  harness.server.answers.saveArtifactFn = (input: { presentation?: unknown }) => {
    saveCalls++;
    if (saveCalls === 1) {
      throw realPresentationWireError("目标最新月透视表列数超过 24 列上限，无法展示透视表");
    }
    return { title: "恢复后的视图", presentation: input.presentation };
  };
  let pinCalls = 0;
  harness.server.answers.listBoardsFn = () => [
    {
      id: "b1",
      title: "经营看板",
      preset: "dashboard",
      visibility: "private",
      owner: "self",
      archived: false,
      revision: 1,
    },
  ];
  harness.server.answers.pinRunFn = () => {
    pinCalls++;
    if (pinCalls === 1) {
      throw realPresentationWireError("目标最新数据分组超过同图上限");
    }
    return { id: "b1", title: "经营看板" };
  };

  const { press, view } = await openStudio({ run: "run_a" }, false);
  // 1. 存为视图：消费真实 serializeBusinessError 产出的 Error，触发自动适配/表格显式恢复
  await press("存为视图");
  const saveDlg = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg.getByRole("button", { name: "存为视图" }));
  });
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  expect(saveDlg.getByRole("alert").textContent).toContain("透视表列数超过 24 列上限");
  expect(saveDlg.getByRole("radio", { name: "自动适配" }).getAttribute("aria-checked")).toBe(
    "true",
  );
  expect(saveDlg.getByRole("radio", { name: "表格" })).toBeTruthy();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg.getByRole("button", { name: "存为视图" }));
  });
  expect(harness.called("saveArtifactFn").at(-1)).toMatchObject({
    presentation: { default_view: "auto" },
  });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();

  // 2. 添加到看板：同样消费真实序列化错误并支持选择「表格」恢复重提
  await press("添加到看板");
  const pinDlg = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg.getByRole("button", { name: "添加" }));
  });
  expect(view.queryByRole("dialog", { name: "添加到看板" })).not.toBeNull();
  expect(pinDlg.getByRole("alert").textContent).toContain("分组超过同图上限");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg.getByRole("radio", { name: "表格" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg.getByRole("button", { name: "添加" }));
  });
  expect(harness.called("pinRunFn").at(-1)).toMatchObject({
    artifact: { presentation: { default_view: "table" } },
  });
  expect(view.queryByRole("dialog", { name: "添加到看板" })).toBeNull();

  // 3. 即使 basePlan 已是 choose，服务端冲突后仍提供「自动适配 / 表格」恢复选项
  const { isPresentationConflict, planWithConflictRecovery } = await import(
    "./SavePresentationChoice"
  );
  expect(isPresentationConflict(realPresentationWireError("冲突"))).toBe(true);
  expect(
    isPresentationConflict(
      Object.assign(
        new Error(
          JSON.stringify({
            status: 400,
            error: {
              code: "VALIDATION_ERROR",
              message: "名称不能为空",
              details: [{ field: "title", message: "必填" }],
            },
          }),
        ),
        { status: 400 },
      ),
    ),
  ).toBe(false);
  const recoveredFromChoose = planWithConflictRecovery(
    {
      kind: "choose",
      reason: "单侧投影",
      options: [
        {
          id: "rank_current",
          label: "当前值排行",
          presentation: { default_view: "chart", plot: { kind: "rank", measure: "headcount" } },
        },
      ],
    },
    true,
  );
  expect(recoveredFromChoose.kind).toBe("choose");
  if (recoveredFromChoose.kind === "choose") {
    expect(recoveredFromChoose.options.map((o) => o.presentation)).toEqual([
      { default_view: "auto" },
      { default_view: "table" },
    ]);
  }

  // 4. P2-3: 同一保存弹窗在途提交期间切换更新方式，绝不解除 pending 保护或发起并发二次提交
  let resolveInFlight: ((value: unknown) => void) | undefined;
  let concurrentCalls = 0;
  harness.server.answers.saveArtifactFn = () => {
    concurrentCalls++;
    return new Promise((resolve) => {
      resolveInFlight = resolve;
    });
  };
  await press("存为视图");
  const dlg3 = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg3.getByRole("radio", { name: "固定不变" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg3.getByRole("button", { name: "存为视图" }));
  });
  expect(concurrentCalls).toBe(1);
  // 在途切回「随数据更新」，提交按钮仍保持禁用且不会发起第二次提交
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg3.getByRole("radio", { name: "随数据更新" }));
  });
  const submitBtn = dlg3.getByRole("button", { name: /^存为视图/, busy: true });
  expect(submitBtn.getAttribute("aria-disabled")).toBe("true");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(submitBtn);
  });
  expect(concurrentCalls).toBe(1);
  await harness.rtl.act(async () => {
    resolveInFlight?.({ title: "单一快照" });
  });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();
});

test("L1 (P1-2 & P2-1) · pending 切换、离开到空地址、加载失败态与迟到异步保存绝不串卡或误关新弹窗", async () => {
  let resolveCardB: ((value: unknown) => void) | undefined;
  let resolveSaveA: ((value: unknown) => void) | undefined;
  harness.server.answers.getCardFn = ({ run_id }: { run_id: string }) => {
    if (run_id === "run_a") return cardOf("run_a");
    if (run_id === "run_pending") {
      return new Promise((resolve) => {
        resolveCardB = resolve;
      });
    }
    if (run_id === "run_b") return cardOf("run_b");
    throw new AppClientError({ code: "NOT_FOUND", message: "卡片不存在" });
  };
  harness.server.answers.saveArtifactFn = ({ run_id }: { run_id: string }) => {
    if (run_id === "run_a") {
      return new Promise((resolve) => {
        resolveSaveA = resolve;
      });
    }
    return { title: "视图 B" };
  };

  const { press, view } = await openStudio({ run: "run_a" }, false);

  // 1. P1-2: 打开 run_a 弹窗 → 切到 pending 的 run_pending → 弹窗当帧关闭，不可提交 run_a
  await press("存为视图");
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  await follow({ run: "run_pending" });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();
  await harness.rtl.act(async () => {
    resolveCardB?.(cardOf("run_pending"));
  });

  // 2. P1-2: 打开弹窗 → 离开到空地址 `{}` → 当帧立即关闭
  await press("存为视图");
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  await follow({});
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();

  // 3. P2-1: run_a 发起异步保存保持 pending → 切到 run_b 打开新弹窗 → run_a 保存迟到完成绝不关闭 run_b 弹窗
  await follow({ run: "run_a" });
  await press("存为视图");
  const dlgA = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlgA.getByRole("button", { name: "存为视图" }));
  });
  await follow({ run: "run_b" });
  await press("存为视图");
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  await harness.rtl.act(async () => {
    resolveSaveA?.({ title: "视图 A" });
  });
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
});

test("L1 & L2 · 切换会话关闭对话删除弹窗；添加到看板所选目标看板消失时报错禁提且不静默改选", async () => {
  const s1 = sessionOf("s1", [asked(1, "q1"), answered(2, [cardOf("run_a")])]);
  const s2 = sessionOf("s2", [asked(1, "q2"), answered(2, [cardOf("run_b")])]);
  harness.server.sessions = [s1, s2];
  const { press, view } = await openStudio({ session: "s1" });
  await press("对话操作");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("menuitem", { name: "删除对话" }));
  });
  expect(view.queryByRole("alertdialog")).not.toBeNull();
  await follow({ session: "s2" });
  expect(view.queryByRole("alertdialog")).toBeNull();
  await harness.reset();

  // L2: 用户显式选择 b2 后，列表刷新不再包含 b2 → 显示不可用提示且禁用提交按钮
  let boards = [
    {
      id: "b1",
      title: "看板一",
      preset: "dashboard" as const,
      visibility: "private" as const,
      owner: "self" as const,
      archived: false,
      revision: 1,
    },
    {
      id: "b2",
      title: "看板二",
      preset: "dashboard" as const,
      visibility: "private" as const,
      owner: "self" as const,
      archived: false,
      revision: 1,
    },
  ];
  harness.server.answers.listBoardsFn = () => boards;
  const page = await openStudio({ run: "run_a" }, false);
  await page.press("添加到看板");
  const dlg = harness.rtl.within(page.view.getByRole("dialog", { name: "添加到看板" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg.getByRole("combobox", { name: "看板" }));
  });
  const opt = page.view
    .getAllByRole("option", { name: "看板二" })
    .find((item) => item.closest("[data-open]"))!;
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.pointerDown(opt);
    harness.rtl.fireEvent.click(opt);
  });
  // b2 在后台消失后刷新看板列表缓存
  boards = [boards[0]!];
  await harness.rtl.act(async () => {
    await page.client.invalidateQueries();
  });
  expect(dlg.getByText(/所选看板已不可用/)).toBeTruthy();
  expect(dlg.getByRole("button", { name: "添加" }).getAttribute("aria-disabled")).toBe("true");
});

test("终局收敛 · 弹窗冲突归属 strategyKey：改名称不抹除已选表格恢复，切策略隔离旧目标迟到冲突", async () => {
  const realPresentationWireError = (message: string) =>
    Object.assign(
      new Error(
        JSON.stringify({
          status: 422,
          error: {
            code: "VALIDATION_ERROR",
            message,
            diagnostics: [
              {
                code: "PARAM_INVALID",
                node_id: "presentation",
                message,
                suggestion: "请改用表格或自动适配",
                disposition: "ask_user",
              },
            ],
          },
        }),
      ),
      { status: 422 },
    );

  // 1. SaveArtifactDialog 同源隐患 #9：冲突 → 选「表格」→ 改名称/说明 → 重提仍发送 { default_view: "table" }
  let saveCalls = 0;
  harness.server.answers.saveArtifactFn = (input: { title: string; presentation?: unknown }) => {
    saveCalls++;
    if (saveCalls === 1) throw realPresentationWireError("最新月透视表列数超限");
    return { title: input.title, presentation: input.presentation };
  };
  const { press, view } = await openStudio({ run: "run_a" }, false);
  await press("存为视图");
  const saveDlg = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg.getByRole("button", { name: "存为视图" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg.getByRole("radio", { name: "表格" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.change(saveDlg.getByLabelText("名称"), {
      target: { value: "调整后的视图名" },
    });
    harness.rtl.fireEvent.change(saveDlg.getByLabelText("说明（可选）"), {
      target: { value: "补充说明" },
    });
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg.getByRole("button", { name: "存为视图" }));
  });
  expect(harness.called("saveArtifactFn").at(-1)).toMatchObject({
    title: "调整后的视图名",
    presentation: { default_view: "table" },
  });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();

  // 2. SaveArtifactDialog 同源隐患 #10：动态提交在途 → 切至固定快照 → 旧动态冲突返回 → 快照不沾染冲突，提交仍继承原图表（presentation: undefined）
  let rejectLiveSave: ((reason?: unknown) => void) | undefined;
  let save2Calls = 0;
  harness.server.answers.saveArtifactFn = (input: { title: string; presentation?: unknown }) => {
    save2Calls++;
    if (save2Calls === 1) {
      return new Promise((_resolve, reject) => {
        rejectLiveSave = reject;
      });
    }
    return { title: input.title, presentation: input.presentation };
  };
  await press("存为视图");
  const saveDlg2 = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg2.getByRole("button", { name: "存为视图" }));
  });
  // 在途切到固定不变（定格快照）
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg2.getByRole("radio", { name: "固定不变" }));
  });
  // 旧动态请求迟到失败
  await harness.rtl.act(async () => {
    rejectLiveSave?.(realPresentationWireError("旧动态目标冲突"));
  });
  expect(saveDlg2.queryByRole("alert")).toBeNull();
  expect(saveDlg2.queryByRole("radio", { name: "自动适配" })).toBeNull();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg2.getByRole("button", { name: "存为视图" }));
  });
  const lastSave = harness.called("saveArtifactFn").at(-1) as Record<string, unknown>;
  expect(lastSave.clock_mode).toBe("fixed");
  expect(lastSave.presentation).toBeUndefined();
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();

  // 3. PinToBoardDialog 同源隐患 #9 & #10：改名保表格恢复 + 动态在途切定格快照后隔离旧冲突
  harness.server.answers.listBoardsFn = () => [
    {
      id: "b1",
      title: "经营看板",
      preset: "dashboard",
      visibility: "private",
      owner: "self",
      archived: false,
      revision: 1,
    },
  ];
  let pinCalls = 0;
  harness.server.answers.pinRunFn = () => {
    pinCalls++;
    if (pinCalls === 1) throw realPresentationWireError("看板动态重放冲突");
    return { id: "b1", title: "经营看板" };
  };
  await press("添加到看板");
  const pinDlg = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg.getByRole("button", { name: "添加" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg.getByRole("radio", { name: "表格" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.change(pinDlg.getByLabelText("名称"), {
      target: { value: "改名后的看板瓦片" },
    });
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg.getByRole("button", { name: "添加" }));
  });
  expect(harness.called("pinRunFn").at(-1)).toMatchObject({
    artifact: { title: "改名后的看板瓦片", presentation: { default_view: "table" } },
  });
  expect(view.queryByRole("dialog", { name: "添加到看板" })).toBeNull();

  let rejectLivePin: ((reason?: unknown) => void) | undefined;
  let pin2Calls = 0;
  harness.server.answers.pinRunFn = () => {
    pin2Calls++;
    if (pin2Calls === 1) {
      return new Promise((_resolve, reject) => {
        rejectLivePin = reject;
      });
    }
    return { id: "b1", title: "经营看板" };
  };
  await press("添加到看板");
  const pinDlg2 = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg2.getByRole("button", { name: "添加" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg2.getByRole("radio", { name: "固定不变" }));
  });
  await harness.rtl.act(async () => {
    rejectLivePin?.(realPresentationWireError("旧动态看板冲突"));
  });
  expect(pinDlg2.queryByRole("alert")).toBeNull();
  expect(pinDlg2.queryByRole("radio", { name: "自动适配" })).toBeNull();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg2.getByRole("button", { name: "添加" }));
  });
  const lastPin = harness.called("pinRunFn").at(-1) as { artifact: Record<string, unknown> };
  expect(lastPin.artifact.clock_mode).toBe("fixed");
  expect(lastPin.artifact.presentation).toBeUndefined();
  expect(view.queryByRole("dialog", { name: "添加到看板" })).toBeNull();
});

function localMetricCards(hasDefault = false) {
  const localCard = cardOf("run_local", {
    title: "研发部定制人数（按组织）",
    trust_badge: "draft",
  });
  localCard.view_spec = {
    ...localCard.view_spec,
    space: "personal",
    metrics: [
      { unit_id: "local_deadbeef", version: "local", local: true, params: { level: "P5" } },
    ],
    group_by: ["org"],
    org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
    sort: [{ column: "headcount", direction: "desc" }],
    limit: 5,
  };
  localCard.reading = {
    ...localCard.reading,
    uses: {
      headcount: {
        key: "headcount",
        unit_id: "local_deadbeef",
        version: "local",
        local: true,
        title: "研发部定制人数",
        status: "draft",
        measure_key: "headcount",
        measure_title: "人数",
        by: [],
        bound_args: {
          level: {
            title: "职级",
            type: "string",
            value: "P5",
            ...(hasDefault && { has_default: true }),
          },
        },
        site: { step: "headcount" },
        reading: countOf("人数", "员工月末快照"),
      },
    },
  };
  const savedCard = cardOf("run_saved_personal", {
    title: "核心在职人数",
    trust_badge: "draft",
  });
  savedCard.view_spec = {
    ...localCard.view_spec,
    space: "personal",
    metrics: [{ unit_id: "m_1234abcd", version: "1", params: { level: "P5" } }],
  };
  savedCard.reading = {
    ...savedCard.reading,
    uses: {
      headcount: {
        ...localCard.reading.uses.headcount!,
        unit_id: "m_1234abcd",
        version: "1",
        local: undefined,
        title: "核心在职人数",
      },
    },
  };

  harness.server.answers.getOrgDirectoryFn = () => ({ organizations: ["Org A"], departments: [] });
  harness.server.answers.getSessionFn = () => ({ principal: { role: "admin" } });
  harness.server.answers.getCardFn = ({ run_id }: { run_id: string }) =>
    run_id === "run_local" ? localCard : cardOf(run_id);
  harness.server.answers.runQueryFn = () => savedCard;
  harness.server.answers.listCertifiedUnitsFn = () => [
    { id: "active_headcount", title: "在职人数", domain: "人员规模" },
  ];

  const saved = { metric_id: "m_1234abcd", version: "1", title: savedCard.title };
  harness.server.answers.defineMetricFn = () => saved;
  return { localCard, savedCard, saved };
}

async function openMetricForm({ press, choose, view }: Awaited<ReturnType<typeof openStudio>>) {
  await press("更多操作");
  await choose("存为个人指标");
  return harness.rtl.within(view.getByRole("dialog", { name: "存为个人指标" }));
}

test("StrictMode 下提取带必填实参的局部指标，定义失败可重试，保留分组、时点、组织与排名并按运行跳转", async () => {
  localMetricCards();
  let defineCalls = 0;
  harness.server.answers.defineMetricFn = (input: {
    from_run?: { run_id: string };
    title?: string;
    domain?: string;
    description?: string;
  }) => {
    defineCalls += 1;
    if (defineCalls === 1) {
      throw new AppClientError({ code: "KERNEL_DIAGNOSTICS", message: "定义校验失败，请重试" });
    }
    return {
      metric_id: "m_1234abcd",
      version: "1",
      status: "draft",
      title: input.title ?? "核心在职人数",
      domain: input.domain,
    };
  };

  const { press, view } = await openStudio({ run: "run_local" }, false, true);
  await press("更多操作");
  expect(view.queryByRole("menuitem", { name: "发布为官方指标" })).toBeNull();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("menuitem", { name: "存为个人指标" }));
  });

  const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为个人指标" }));
  const titleInput = dialog.getByLabelText("名称") as HTMLInputElement;
  expect(titleInput.value).toBe("研发部定制人数");

  // 切页立即关闭弹窗，返回原卡片不会自动弹回
  await follow({ run: "run_other" });
  expect(view.queryByRole("dialog", { name: "存为个人指标" })).toBeNull();
  await follow({ run: "run_local" });
  expect(view.queryByRole("dialog", { name: "存为个人指标" })).toBeNull();

  // 重新打开、填写名称/业务域/说明并验证失败提示与重试闭环
  await press("更多操作");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("menuitem", { name: "存为个人指标" }));
  });
  const reopened = harness.rtl.within(view.getByRole("dialog", { name: "存为个人指标" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.change(reopened.getByLabelText("名称"), {
      target: { value: "核心在职人数" },
    });
  });
  await press("选择已有业务域");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("menuitem", { name: "人员规模" }));
    harness.rtl.fireEvent.change(reopened.getByLabelText("说明（可选）"), {
      target: { value: "研发口径留存" },
    });
    harness.rtl.fireEvent.click(reopened.getByRole("button", { name: "存为个人指标" }));
  });
  expect(reopened.getByRole("alert").textContent).toBe("定义校验失败，请重试");

  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(reopened.getByRole("button", { name: "存为个人指标" }));
  });
  expect(harness.called("defineMetricFn").at(-1)).toEqual({
    from_run: { run_id: "run_local" },
    title: "核心在职人数",
    domain: "人员规模",
    description: "研发口径留存",
  });
  expect(view.queryByRole("dialog", { name: "存为个人指标" })).toBeNull();
  expect(address).toEqual({ run: "run_saved_personal" });
  expect(harness.called("runQueryFn")).toEqual([
    {
      metrics: [{ unit_id: "m_1234abcd", version: "1", params: { level: "P5" } }],
      group_by: ["org"],
      clock: { kind: "point", at: "2026-11" },
      org_scope: [{ kind: "scoped", organizations: ["Org A"] }],
      sort: [{ column: "headcount", direction: "desc" }],
      limit: 5,
    },
  ]);
  await press("后退");
  expect(address).toEqual({ run: "run_local" });
  await press("前进");
  expect(address).toEqual({ run: "run_saved_personal" });
  expect(harness.called("runQueryFn")).toHaveLength(1);

  // 跳转到具名个人指标后，管理员立即看到「发布为官方指标」且不再显示「存为个人指标」
  await press("更多操作");
  expect(view.queryByRole("menuitem", { name: "存为个人指标" })).toBeNull();
  expect(view.getByRole("menuitem", { name: "发布为官方指标" })).toBeTruthy();
});

test("提取后若组织子句完全不可见，保留原卡片并提示重新选择，不发起全量查询", async () => {
  const { localCard } = localMetricCards();
  localCard.view_spec.space = "shared";
  harness.server.answers.getOrgDirectoryFn = () => ({ organizations: ["Org B"], departments: [] });
  const page = await openStudio({ run: "run_local" }, false, true);
  const dialog = await openMetricForm(page);
  await page.press("存为个人指标");
  expect(dialog.getByRole("alert").textContent).toContain("重新选择组织范围");
  expect(dialog.getByText(/已存为个人指标/)).toBeTruthy();
  expect(harness.called("runQueryFn")).toHaveLength(0);
  expect(harness.called("defineMetricFn")).toHaveLength(1);
  expect(address).toEqual({ run: "run_local" });
});

test("提取保留覆盖默认值的实参，剔除目录外组织，首次打开失败只重试查询", async () => {
  const { localCard, savedCard } = localMetricCards(true);
  localCard.view_spec.space = "shared";
  harness.server.answers.getOrgDirectoryFn = () => ({ organizations: ["Org B"], departments: [] });
  delete localCard.view_spec.org_scope;
  localCard.view_spec.compare_to = {
    org_scope: [{ kind: "scoped", organizations: ["Org A", "Org B"] }],
  };
  localCard.view_spec.sort = [{ column: "headcount", direction: "desc", value: "delta" }];
  harness.server.answers.runQueryFn = () => {
    throw new AppClientError({ code: "KERNEL_DIAGNOSTICS", message: "查询失败，请重试" });
  };
  const page = await openStudio({ run: "run_local" }, false, true);
  const dialog = await openMetricForm(page);
  await page.press("存为个人指标");
  expect(dialog.getByRole("alert").textContent).toContain("查询失败");
  expect(address).toEqual({ run: "run_local" });
  harness.server.answers.runQueryFn = () => savedCard;
  await page.press("重新打开");
  expect(harness.called("defineMetricFn")).toEqual([
    { from_run: { run_id: "run_local" }, title: "研发部定制人数" },
  ]);
  expect(harness.called("runQueryFn")).toHaveLength(2);
  for (const query of harness.called("runQueryFn")) {
    expect(query).toMatchObject({ metrics: [{ unit_id: "m_1234abcd", params: { level: "P5" } }] });
    expect(query).not.toHaveProperty("org_scope");
    expect(query).toHaveProperty("compare_to.org_scope", [
      { kind: "scoped", organizations: ["Org B"] },
    ]);
    expect(query).toHaveProperty("sort", localCard.view_spec.sort);
  }
  expect(address).toEqual({ run: "run_saved_personal" });
});

test("StrictMode 下关闭并重开同一卡片重置表单，旧定义与切页后的首次查询均不能跳转", async () => {
  const { saved, savedCard } = localMetricCards();
  const write = Promise.withResolvers<typeof saved>();
  const read = Promise.withResolvers<typeof savedCard>();
  harness.server.answers.defineMetricFn = () => write.promise;
  harness.server.answers.runQueryFn = () => read.promise;
  const page = await openStudio({ run: "run_local" }, false, true);
  const first = await openMetricForm(page);
  await page.type(first.getByLabelText("名称"), "旧表单");
  await page.type(first.getByLabelText("说明（可选）"), "旧说明");
  await page.press("存为个人指标");
  expect(harness.called("defineMetricFn")).toHaveLength(1);
  await page.press("关闭");
  const fresh = await openMetricForm(page);
  await harness.rtl.act(async () => write.resolve(saved));
  expect(harness.called("runQueryFn")).toHaveLength(0);
  expect((fresh.getByLabelText("名称") as HTMLInputElement).value).toBe("研发部定制人数");
  expect((fresh.getByLabelText("说明（可选）") as HTMLTextAreaElement).value).toBe("");
  await page.press("存为个人指标");
  expect(harness.called("runQueryFn")).toHaveLength(1);
  await follow({ run: "run_other" });
  await harness.rtl.act(async () => read.resolve(savedCard));
  expect(address).toEqual({ run: "run_other" });
  expect(page.view.queryByRole("dialog", { name: "存为个人指标" })).toBeNull();
});
