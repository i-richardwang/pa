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
              bound_args: {
                by: { title: "分组维度", type: "dimensions" as const, value: groupBy },
              },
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
  await press("卡片 run_dedup_R");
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
  expect((view.getByRole("button", { name: "前进" }) as HTMLButtonElement).disabled).toBe(false);
  await press("卡片 run_all");
  await choose(/卡片 run_dedup_R/);
  expect(address.run).toBe("run_dedup_R");
  expect((view.getByRole("button", { name: "前进" }) as HTMLButtonElement).disabled).toBe(false);
});

test("全局 AI 抽屉下钻交接 CardVisit 到探索页（StrictMode）：保留原 in 筛选，后续裸链接仍无状态", async () => {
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
            bound_args: {
              by: { title: "分组维度", type: "dimensions", value: groupBy },
            },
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
  // Drill `甲` inside GlobalCopilotDrawer -> hands off CardVisit to StudioPage in StrictMode.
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

  // 2. Open another card C, card-back twice to handed-off R, then external browser-back to B:
  //    Studio must NOT skip external address B just because `current.visit === initialVisit`.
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
