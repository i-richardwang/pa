// @vitest-environment happy-dom
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { StrictMode, useState } from "react";
import { agentHarness, cardOf } from "../../../tests/agent_harness";
import { countOf } from "../../../tests/definitions";
import { AppClientError } from "#/lib/errors";
import type { AgentCopilot } from "#/shared/agent/copilot_context";
import type { ExploreSearch } from "./explore_model";

let harness: Awaited<ReturnType<typeof agentHarness>>;
let modules: typeof import("./ExplorePage") &
  typeof import("#/shared/agent/copilot_context") &
  typeof import("#/shared/agent/AgentWorkspace") &
  typeof import("../../../tests/shell_chrome");
let copilot: AgentCopilot;
let address: ExploreSearch;
let follow: (search: ExploreSearch) => Promise<void>;

beforeAll(async () => {
  harness = await agentHarness();
  modules = {
    ...(await import("./ExplorePage")),
    ...(await import("#/shared/agent/copilot_context")),
    ...(await import("#/shared/agent/AgentWorkspace")),
    ...(await import("../../../tests/shell_chrome")),
  };
});
afterEach(() => harness.reset());
afterAll(() => harness.close());

function Explore({ initial, visited }: { initial: ExploreSearch; visited: string[] }) {
  const [search, setSearch] = useState(initial);
  copilot = modules.useAgentCopilot();
  address = search;
  follow = (next) => harness.rtl.act(async () => setSearch(next));
  return (
    <modules.ShellChrome>
      {copilot.open && (
        <modules.AgentWorkspace
          presentation="docked"
          onToggleExpand={() => {}}
          onNavigate={() => {}}
        />
      )}
      <modules.ExplorePage
        onNavigate={(href) => visited.push(href)}
        onSearchChange={(update) => setSearch(update)}
        search={search}
      />
    </modules.ShellChrome>
  );
}

async function openExplore(initial: ExploreSearch, enabled = true, strict = false) {
  harness.server.answers.getCardFn ??= ({ run_id }: { run_id: string }) => cardOf(run_id);
  const visited: string[] = [];
  const explore = <Explore initial={initial} visited={visited} />;
  const page = await harness.mount(strict ? <StrictMode>{explore}</StrictMode> : explore, enabled);
  const choose = (name: string | RegExp) => page.click(page.view.getByRole("menuitem", { name }));
  const press = async (name: string | RegExp) => {
    if (name === "存为视图" || name === "添加到看板") {
      await page.press("保存");
      return choose(name);
    }
    return page.press(name);
  };
  return { ...page, press, visited, choose };
}

test("探索图表和助手并列，引用当前运行不改变分析地址", async () => {
  const { view, press } = await openExplore({ run: "run_a" });
  await harness.rtl.act(async () => copilot.openCopilot());
  expect(view.getByRole("region", { name: "探索结果" })).toBeTruthy();
  expect(view.getByRole("textbox", { name: "向 AI 助手提问" })).toBeTruthy();
  expect(copilot.mentions).toMatchObject([{ kind: "card", id: "run_a" }]);
  await follow({ run: "run_b" });
  expect(copilot.mentions).toMatchObject([{ kind: "card", id: "run_a" }]);
  await press("引用当前页");
  expect(copilot.mentions.map((m) => m.id)).toEqual(["run_a", "run_b"]);
  await press("最近打开");
  expect(view.getAllByRole("menuitem").map((m) => m.textContent)).toEqual([
    "卡片 run_a2026年11月 · 按组织",
  ]);
  await press("返回探索");
  expect(view.getByRole("button", { name: "最近打开" })).toBeTruthy();
  expect(address).toEqual({});
  expect(copilot.page).toBeUndefined();
  expect(copilot.open).toBe(true);
});
test("地址里的卡片不存在时可选择指标分析", async () => {
  const gone = (what: string) => {
    throw new AppClientError({ code: "NOT_FOUND", message: `${what}不存在` });
  };
  harness.server.answers.getCardFn = () => gone("分析结果");
  const card = await openExplore({ run: "run_gone" });
  expect(card.view.getByRole("alert").textContent).toContain("找不到这张卡片");
  await card.click(card.view.getByRole("button", { name: "选择指标分析" }));
  expect(card.view.getByRole("region", { name: "指标目录" })).toBeTruthy();
});
test("直接提交表单也不能保存空白名称的视图", async () => {
  const { press, view, type } = await openExplore({ run: "run_a" }, false);
  await press("存为视图");
  const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  const name = dialog.getByLabelText("名称") as HTMLInputElement;
  await type(name, "   ");
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.submit(name.form!);
  });
  expect(harness.called("saveArtifactFn")).toHaveLength(0);
});

test("存为视图带上当时选定的展示方式；没选过则由结果决定", async () => {
  harness.server.answers.saveArtifactFn = () => ({ title: "视图" });
  const { press, view } = await openExplore({ run: "run_a" }, false);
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
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("radio", { name: "图表" }));
  });
  if (view.queryByRole("button", { name: "图表类型" })) {
    await press("图表类型");
    await harness.rtl.act(async () => {
      harness.rtl.fireEvent.click(view.getByRole("menuitemradio", { name: "组合图" }));
    });
  }
  expect(await save()).toEqual({
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate" }],
    },
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("radio", { name: "表格" }));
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
  const { press, view } = await openExplore({ run: "run_delta" }, false);

  await press("显示差值");
  await press("存为视图");
  const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  expect(dialog.getByText(/保存后无法按差值排名/)).toBeTruthy();
  expect(dialog.getByText(/仅保留当前侧结果/)).toBeTruthy();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("radio", { name: "折线图" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("button", { name: "仅保存当前侧" }));
  });
  expect(harness.called("saveArtifactFn").at(-1)).toMatchObject({
    drop_comparison: true,
    presentation: {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
    },
  });

  await press("存为视图");
  const options = view.getByRole("radiogroup", { name: "更新方式" });
  expect(harness.rtl.within(options).getAllByRole("radio")).toHaveLength(2);
  expect(view.queryByRole("button", { name: "分别设置口径、数据和月份" })).toBeNull();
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
  const { press, view } = await openExplore({ run: "run_a" }, false);

  await press("存为视图");
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  await follow({ run: "run_b" });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();
  expect(harness.called("saveArtifactFn")).toHaveLength(0);
  await follow({ run: "run_a" });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();

  await press("添加到看板");
  expect(view.queryByRole("dialog", { name: "添加到看板" })).not.toBeNull();
  await follow({ run: "run_b" });
  expect(view.queryByRole("dialog", { name: "添加到看板" })).toBeNull();
  expect(harness.called("pinRunFn")).toHaveLength(0);
});

test("目录在侧边打开：勾选在收起后保留，组合查看后目录收起并打开卡片", async () => {
  harness.server.answers.listCertifiedUnitsFn = () => [
    { id: "headcount", title: "在职人数", domain: "人员规模" },
    { id: "leave_rate", title: "离职率", domain: "人员流动" },
  ];
  const card = cardOf("run_both");
  card.view_spec.metrics.push({ unit_id: "leave_rate", version: "1" });
  harness.server.answers.runQueryFn = () => card;
  const { press, view, click } = await openExplore({});
  await press("选择指标分析");
  await click(view.getByRole("checkbox", { name: "勾选组合指标 在职人数" }));
  await press("关闭");
  await press("选择指标分析");
  await click(view.getByRole("checkbox", { name: "勾选组合指标 离职率" }));
  await press("组合查看（2 项）");
  expect(address).toEqual({ metrics: "headcount,leave_rate" });
  expect(harness.called("runQueryFn")).toEqual([
    { metrics: [{ unit_id: "headcount" }, { unit_id: "leave_rate" }] },
  ]);
  expect(view.queryByRole("region", { name: "指标目录" })).toBeNull();
  const result = view.getByRole("region", { name: "探索结果" });
  expect(
    harness.rtl.within(result).getByRole("heading", { level: 2, name: "卡片 run_both" }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(result);
});

async function selectBeforeNavigation() {
  harness.server.answers.listCertifiedUnitsFn = () => [
    { id: "headcount", title: "在职人数", domain: "人员规模" },
  ];
  harness.server.answers.runQueryFn = () => cardOf("run_selected");
  // Hold the route change so the trigger is still on screen when the drawer closes.
  let next: ExploreSearch = {};
  const explore = (search: ExploreSearch) => (
    <modules.ShellChrome>
      <modules.ExplorePage
        search={search}
        onSearchChange={(update) => {
          next = update;
        }}
        onNavigate={() => {}}
      />
    </modules.ShellChrome>
  );
  const page = await harness.mount(explore({}));
  const trigger = page.view.getByRole("button", { name: "选择指标分析" });
  trigger.focus();
  await page.click(trigger);
  const popup = page.view.getByRole("dialog", { name: "选择指标分析" });
  const started = Promise.withResolvers<void>();
  const exit = Promise.withResolvers<void>();
  Object.defineProperty(popup, "getAnimations", {
    value() {
      started.resolve();
      return [{ finished: exit.promise }];
    },
  });
  await page.press("在职人数");
  await started.promise;
  expect(next).toEqual({ unit: "headcount" });
  expect(popup.isConnected).toBe(true);
  expect(popup.hasAttribute("data-ending-style")).toBe(true);
  return {
    view: page.view,
    trigger,
    popup,
    navigate: () => page.show(explore(next)),
    reopen: () => page.click(trigger),
    finish: () => harness.rtl.act(async () => exit.resolve()),
  };
}

test("选中指标后退出动画完成，焦点交给新卡片", async () => {
  const { view, popup, trigger, finish, navigate } = await selectBeforeNavigation();
  await finish();
  expect(popup.isConnected).toBe(false);
  expect(trigger.isConnected).toBe(true);
  expect(document.activeElement).not.toBe(trigger);
  await navigate();
  const result = view.getByRole("region", { name: "探索结果" });
  expect(
    harness.rtl.within(result).getByRole("heading", { name: "卡片 run_selected" }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(result);
});

test("选中指标后在退出动画结束前重开目录，Escape 将焦点还给本次触发按钮", async () => {
  const { view, popup, trigger, finish, reopen } = await selectBeforeNavigation();
  trigger.focus();
  await reopen();
  await finish();
  expect(view.getByRole("dialog", { name: "选择指标分析" })).toBe(popup);
  const input = view.getByRole("searchbox", { name: "搜索指标" });
  input.focus();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.keyDown(input, { key: "Escape" });
  });
  await harness.rtl.waitFor(() => expect(popup.isConnected).toBe(false));
  expect(document.activeElement).toBe(trigger);
});

test("探索首页按行打开视图，定义通过菜单阅读", async () => {
  harness.server.answers.listOfficialViewsFn = () => [
    { id: "v", title: "经营概览", metrics: [], domain: "规模" },
  ];
  const { view, press, visited, choose } = await openExplore({}, false);
  await press("视图操作：经营概览");
  await choose("查看定义");
  expect(view.getByRole("dialog")).toBeTruthy();
  await press("关闭");
  await press("经营概览");
  expect(visited).toEqual(["/explore?view=v"]);
});
test("下钻返回时恢复本次访问的筛选，重新打开同一运行时作废旧请求", async () => {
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
    run_id === "run_in" ? cardIn : run_id === "run_dedup_R" ? sharedDedupR : cardAll;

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

  const { view, press, choose } = await openExplore({ run: "run_in" });
  const drillCell = (name: string) =>
    harness.rtl.act(async () => {
      const table = document.querySelector('[data-stage="table"]') as HTMLElement;
      const btn = Array.from(table.querySelectorAll("button")).find((b) =>
        b.textContent?.includes(name),
      )!;
      harness.rtl.fireEvent.click(btn);
    });

  await drillCell("甲");
  expect(address.run).toBe("run_dedup_R");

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

  await press("最近打开");
  await choose(/卡片 run_in/);
  await drillCell("甲");
  holdNextBack = true;
  await press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: inFilters,
  });
  await press("最近打开");
  expect(view.queryByRole("menuitem", { name: /卡片 run_dedup_R/ })).toBeNull();
  await choose(/卡片 run_in/);
  await press("最近打开");
  await choose(/卡片 run_dedup_R/);
  await harness.rtl.act(async () => {
    pendingBackResolve?.(cardIn);
  });
  expect(address.run).toBe("run_dedup_R");

  await press("返回事业部");
  expect(harness.called("rerunCardFn").at(-1)).toMatchObject({
    group_by: ["organization_name"],
    filters: [],
  });
});

test("非连续双月折线图添加到动态看板时选择单侧展示，定稿或固定快照保留折线", async () => {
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

  const { press, view } = await openExplore({ run: "run_two_months" }, false);
  const reads = harness.called("listPersonalMetricsFn").length;
  await press("添加到看板");
  const dialog = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  // 默认动态看板将非连续双月转为 latest（单时点），必须呈现「指标卡 / 表格」选项而非直接继承折线
  expect(dialog.getByRole("radio", { name: "指标卡" })).toBeTruthy();
  expect(dialog.getByRole("radio", { name: "表格" })).toBeTruthy();

  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("radio", { name: "保存当前结果（固定不变）" }));
  });
  expect(dialog.queryByRole("radio", { name: "指标卡" })).toBeNull();

  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dialog.getByRole("radio", { name: "持续跟踪（随数据更新）" }));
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

test("服务端拒绝图表时允许改选自动适配或表格，提交期间切换更新方式不会重复保存", async () => {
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

  const { press, view } = await openExplore({ run: "run_a" }, false);
  await press("存为视图");
  const saveDlg = harness.rtl.within(view.getByRole("dialog", { name: "存为视图" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg.getByRole("button", { name: "存为视图" }));
  });
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  expect(saveDlg.getByText(/数据无法用当前图表展示/)).toBeTruthy();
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

  await press("添加到看板");
  const pinDlg = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(pinDlg.getByRole("button", { name: "添加" }));
  });
  expect(view.queryByRole("dialog", { name: "添加到看板" })).not.toBeNull();
  expect(pinDlg.getByText(/数据无法用当前图表展示/)).toBeTruthy();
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

  const { isPresentationConflict, planWithConflictRecovery } = await import(
    "#/shared/SavePresentationChoice"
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
    harness.rtl.fireEvent.click(dlg3.getByRole("radio", { name: "保存当前结果（固定不变）" }));
  });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg3.getByRole("button", { name: "存为视图" }));
  });
  expect(concurrentCalls).toBe(1);
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(dlg3.getByRole("radio", { name: "持续跟踪（随数据更新）" }));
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

test("切换运行时关闭保存弹窗，迟到的保存结果不会关闭新弹窗", async () => {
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

  const { press, view } = await openExplore({ run: "run_a" }, false);

  await press("存为视图");
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  await follow({ run: "run_pending" });
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();
  await harness.rtl.act(async () => {
    resolveCardB?.(cardOf("run_pending"));
  });

  await press("存为视图");
  expect(view.queryByRole("dialog", { name: "存为视图" })).not.toBeNull();
  await follow({});
  expect(view.queryByRole("dialog", { name: "存为视图" })).toBeNull();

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

test("添加到看板时所选目标消失会禁用提交", async () => {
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
  const page = await openExplore({ run: "run_a" }, false);
  await page.press("添加到看板");
  const dlg = harness.rtl.within(page.view.getByRole("dialog", { name: "添加到看板" }));
  const select = await dlg.findByRole("combobox", { name: "看板" });
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(select);
  });
  const opt = page.view
    .getAllByRole("option", { name: "看板二" })
    .find((item) => item.closest("[data-open]"))!;
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.pointerDown(opt);
    harness.rtl.fireEvent.click(opt);
  });
  expect(select.textContent).toContain("看板二");
  boards = [boards[0]!];
  await harness.rtl.act(async () => {
    await page.client.invalidateQueries();
  });
  expect(await dlg.findByText(/所选看板已不可用/)).toBeTruthy();
  expect(select.textContent).toContain("原看板已不可用");
  expect(harness.called("pinRunFn")).toHaveLength(0);
  expect(dlg.getByRole("button", { name: "添加" }).getAttribute("aria-disabled")).toBe("true");
});

test("改名保留已选的图表恢复方式，切换保存策略隔离旧请求的错误", async () => {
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
  harness.server.answers.saveArtifactFn = (input: { title: string; presentation?: unknown }) => {
    saveCalls++;
    if (saveCalls === 1) throw realPresentationWireError("最新月透视表列数超限");
    return { title: input.title, presentation: input.presentation };
  };
  const { press, view } = await openExplore({ run: "run_a" }, false);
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
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(saveDlg2.getByRole("radio", { name: "保存当前结果（固定不变）" }));
  });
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
    harness.rtl.fireEvent.click(pinDlg2.getByRole("radio", { name: "保存当前结果（固定不变）" }));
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

async function openMetricForm({ press, choose, view }: Awaited<ReturnType<typeof openExplore>>) {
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

  const { press, view } = await openExplore({ run: "run_local" }, false, true);
  await press("更多操作");
  expect(view.queryByRole("menuitem", { name: "发布为官方指标" })).toBeNull();
  await harness.rtl.act(async () => {
    harness.rtl.fireEvent.click(view.getByRole("menuitem", { name: "存为个人指标" }));
  });

  const dialog = harness.rtl.within(view.getByRole("dialog", { name: "存为个人指标" }));
  const titleInput = dialog.getByLabelText("名称") as HTMLInputElement;
  expect(titleInput.value).toBe("研发部定制人数");

  await follow({ run: "run_other" });
  expect(view.queryByRole("dialog", { name: "存为个人指标" })).toBeNull();
  await follow({ run: "run_local" });
  expect(view.queryByRole("dialog", { name: "存为个人指标" })).toBeNull();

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

  expect(harness.called("runQueryFn")).toHaveLength(1);

  await press("更多操作");
  expect(view.queryByRole("menuitem", { name: "存为个人指标" })).toBeNull();
  expect(view.getByRole("menuitem", { name: "发布为官方指标" })).toBeTruthy();
});

test("提取后若组织子句完全不可见，保留原卡片并提示重新选择，不发起全量查询", async () => {
  const { localCard } = localMetricCards();
  localCard.view_spec.space = "shared";
  harness.server.answers.getOrgDirectoryFn = () => ({ organizations: ["Org B"], departments: [] });
  const page = await openExplore({ run: "run_local" }, false, true);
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
  const page = await openExplore({ run: "run_local" }, false, true);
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
  const page = await openExplore({ run: "run_local" }, false, true);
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

test("返回探索导航尚未提交时不提前清除失败状态，支持历史来源页签返回已存视图", async () => {
  const pendingLeaves: ExploreSearch[] = [];
  harness.server.answers.getCardFn = ({ run_id }: { run_id: string }) => {
    if (run_id === "run_bad")
      throw new AppClientError({ code: "NOT_FOUND", message: "分析结果不存在" });
    return cardOf(run_id);
  };
  let setAddress!: (next: ExploreSearch) => void;
  function DeferredLeaveExplore() {
    const [search, setSearch] = useState<ExploreSearch>({ run: "run_a" });
    setAddress = setSearch;
    return (
      <modules.ShellChrome>
        <modules.ExplorePage
          onNavigate={() => {}}
          onSearchChange={(next) => {
            if (!next.run) pendingLeaves.push(next);
            else setSearch(next);
          }}
          returnTab="saved"
          search={search}
        />
      </modules.ShellChrome>
    );
  }
  const page = await harness.mount(<DeferredLeaveExplore />, false);
  expect(page.view.getByRole("heading", { level: 2, name: "卡片 run_a" })).toBeTruthy();
  await harness.rtl.act(async () => setAddress({ run: "run_bad" }));
  expect(page.view.getByRole("alert").textContent).toContain("分析结果不存在");
  await page.press("返回探索");
  expect(pendingLeaves).toEqual([{ tab: "saved" }]);
  expect(page.view.getByRole("alert").textContent).toContain("分析结果不存在");
  await harness.rtl.act(async () => setAddress({ tab: "saved" }));
  expect(page.view.queryByRole("alert")).toBeNull();
  expect(page.view.queryByRole("heading", { level: 2, name: "卡片 run_a" })).toBeNull();
});

test("查看最新结果时按新运行标记更新方式", async () => {
  const old = cardOf("r_old", { stale: true });
  const next = cardOf("r_new", { publication_version: "v2", meta: { ...old.meta, vintage: "v2" } });
  harness.server.answers.runArtifactFn = () => ({
    payload: old,
    resolved_pins: {
      logic: { mode: "pinned", unit_id: "headcount", unit_version: "1" },
      vintage: { mode: "pinned", publication_version: "v1" },
      clock: { mode: "fixed" },
    },
  });
  harness.server.answers.rerunCardFn = () => next;
  const { press, view } = await openExplore({ artifact: "view_saved" });
  expect(view.queryByRole("button", { name: "最近打开" })).toBeNull();
  expect(view.queryByRole("button", { name: "选择指标分析" })).toBeNull();
  expect(view.getByRole("button", { name: /固定不变/ })).toBeTruthy();
  await harness.rtl.act(async () => copilot.openCopilot());
  await press("查看最新结果");
  expect(address.run).toBe("r_new");
  expect(copilot.mentions.map((m) => m.id)).toEqual(["r_new"]);
  expect(view.queryByRole("button", { name: /固定不变/ })).toBeNull();
  await press("回到原视图");
  expect(address.artifact).toBe("view_saved");
  expect(view.getByRole("button", { name: /固定不变/ })).toBeTruthy();
});

test("添加到看板锁定初始目标，切为团队共享必须重选", async () => {
  const a = {
    id: "a",
    title: "看板一",
    owner: "self",
    preset: "dashboard",
    visibility: "private",
    archived: false,
    revision: 1,
  };
  const b = { ...a, id: "b", title: "看板二", visibility: "shared" };
  let boards = [a, b];
  harness.server.answers.listBoardsFn = () => boards;
  const { view, press, client } = await openExplore({ run: "run_a" });
  await press("添加到看板");
  const dlg = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  const refresh = () =>
    harness.rtl.act(async () => {
      await client.invalidateQueries();
    });
  boards = [b, a];
  await refresh();
  expect(dlg.getByRole("combobox", { name: "看板" }).textContent).toContain("看板一");
  boards = [b, { ...a, visibility: "shared", revision: 2 }];
  await refresh();
  expect(dlg.getByRole("alert").textContent).toContain("团队共享");
  expect(dlg.getByRole("button", { name: "添加" }).getAttribute("aria-disabled")).toBe("true");
  expect(harness.called("pinRunFn")).toHaveLength(0);
});
test("获取目标失败就地重试，不把失败当作没有看板", async () => {
  harness.server.answers.listBoardsFn = () => {
    throw new Error("请求失败");
  };
  const { view, press, click } = await openExplore({ run: "run_a" });
  await press("添加到看板");
  const dlg = harness.rtl.within(view.getByRole("dialog", { name: "添加到看板" }));
  expect(dlg.getByRole("alert")).toBeTruthy();
  expect(dlg.queryByRole("combobox", { name: "看板" })).toBeNull();
  harness.server.answers.listBoardsFn = () => [];
  await click(dlg.getByRole("button", { name: "重试" }));
  expect(dlg.getByRole("combobox", { name: "看板" }).textContent).toContain("新建看板或报告");
});
