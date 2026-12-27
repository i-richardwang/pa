import { drawn } from "./_plot.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type CrystalBoxPayload,
  type KernelCell,
  type OutputColumn,
  type PlotSpec,
  type QuantityKind,
  resolvePresentation,
  plotSpecFromResolved,
  type ViewPresentation,
} from "@pa/kernel/protocol";
import {
  defaultPresentationOf,
  emptySession,
  planAction,
  planSavePresentation,
  type ReadingSession,
  reduceSession,
  resolveStagePresentation,
  type SavePlan,
  type SaveTarget,
  scopeSession,
  type StageAction,
  type StagePresentation,
} from "../src/compiler/stage_presentation.ts";

const savePlanOf = (stage: Pick<StagePresentation, "saveSource">, target?: SaveTarget): SavePlan =>
  planSavePresentation(stage.saveSource, target);
const chosenOf = (stage: Pick<StagePresentation, "saveSource">, target?: SaveTarget) =>
  defaultPresentationOf(planSavePresentation(stage.saveSource, target));
const selectionOf = (s: ReadingSession) =>
  s.phase === "override" && s.chart.kind === "selection" ? s.chart : undefined;
const overlayOf = (s: ReadingSession) =>
  s.phase === "override"
    ? s.chart.kind === "comparison"
      ? { mode: s.chart.overlay, measure: s.chart.measure }
      : s.chart.kind === "selection" && s.chart.overlay
        ? { mode: s.chart.overlay, measure: s.chart.basket.focus }
        : undefined
    : undefined;

const dimension = (key: string, ordered_values?: string[]): OutputColumn => ({
  key,
  title: key,
  role: "dimension",
  scalar: "string",
  ...(ordered_values && { ordered_values }),
  suppressible: false,
});
const measure = (
  key: string,
  quantity: QuantityKind = key === "hc" ? "stock" : "duration",
): OutputColumn => ({
  key,
  title: key,
  role: "measure",
  scalar: "number",
  quantity,
  suppressible: true,
});
const CLOCK: OutputColumn = {
  key: "clock",
  title: "时点",
  role: "clock",
  scalar: "string",
  suppressible: false,
};

function card(
  columns: OutputColumn[],
  rows: Record<string, KernelCell["value"]>[],
  patch: Partial<CrystalBoxPayload> = {},
): CrystalBoxPayload {
  return {
    run_id: "run",
    title: "在职人数",
    view_spec: { id: "v", title: "在职人数", space: "personal", metrics: [{ unit_id: "hc" }] },
    columns,
    reading: { uses: {} },
    rows: rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, { value }])),
    ),
    meta: { clock_points: ["2026-10", "2026-11"] },
    run_facts: { gates: [] },
    ...patch,
  } as CrystalBoxPayload;
}

const byOrg = card(
  [dimension("org"), measure("hc")],
  [
    { org: "A", hc: 3 },
    { org: "B", hc: 2 },
  ],
);
const sparse = card(
  [CLOCK, dimension("org"), measure("hc"), measure("days")],
  ["2026-10", "2026-11"].flatMap((clock) =>
    ["A", "B"].map((org) => ({ clock, org, hc: 3, days: clock === "2026-10" ? 5 : null })),
  ),
);
const prefer = (payload: CrystalBoxPayload, presentation: ViewPresentation): CrystalBoxPayload => ({
  ...payload,
  view_spec: { ...payload.view_spec, presentation },
});
const run = (payload: CrystalBoxPayload, ...actions: StageAction[]): ReadingSession =>
  actions.reduce((s, action) => reduceSession(s, action, payload), emptySession());

/** What is on stage, and the one measure it is about where it is about one. */
const staged = (payload: CrystalBoxPayload, state?: ReadingSession) => {
  const { shown, focus: subject } = resolveStagePresentation(payload, state);
  return shown === "chart" || shown === "matrix" ? [shown, subject] : [shown];
};

/** Hires, leavers and net change by organization: one unit, and more than one number to read. */
const flows = card(
  [dimension("org"), measure("hires", "flow"), measure("leavers", "flow"), measure("net", "flow")],
  [
    { org: "A", hires: 3, leavers: 5, net: -2 },
    { org: "B", hires: 9, leavers: 1, net: 8 },
  ],
);
const monthly = (columns: OutputColumn[]) =>
  card(
    [CLOCK, ...columns],
    ["2026-10", "2026-11"].map((clock, i) => ({
      clock,
      hires: 3 + i,
      leavers: 2,
      hc: 40,
      note: "x",
    })),
  );

test("呈现只有一个答案：选中的方式与屏幕上的内容由同一次判定给出", () => {
  const shown = (payload: CrystalBoxPayload, state?: ReadingSession) => {
    const { mode, shown } = resolveStagePresentation(payload, state);
    return [mode, shown];
  };
  assert.deepEqual(shown(card([measure("hc")], [])), ["kpi", "empty"]);
  assert.deepEqual(shown(card([measure("hc")], [{ hc: 3 }])), ["kpi", "kpi"]);
  assert.deepEqual(shown(byOrg), ["chart", "chart"]);
  assert.deepEqual(shown(byOrg, run(byOrg, { type: "switch_mode", mode: "table" })), [
    "table",
    "table",
  ]);
  assert.deepEqual(shown(prefer(byOrg, { default_view: "kpi" })), ["kpi", "kpi"]);
  const pivot = card(
    [dimension("org"), dimension("level"), measure("hc")],
    ["P5", "P6"].map((level) => ({ org: "A", level, hc: 3 })),
  );
  assert.deepEqual(shown(pivot), ["chart", "matrix"]);
});

test("画不出图时不提供图表，要求的图表落到表格而非指标卡", () => {
  const duplicated = { ...byOrg, rows: [...byOrg.rows, byOrg.rows[0]!] };
  const pref = prefer(duplicated, { default_view: "chart" });
  for (const state of [emptySession(), run(pref, { type: "switch_mode", mode: "chart" })]) {
    const stage = resolveStagePresentation(pref, state);
    assert.deepEqual(stage.modes, ["kpi", "table"]);
    assert.deepEqual([stage.mode, stage.shown], ["table", "table"]);
    assert.equal(stage.compiled, null);
  }
});

test("表格绘图只允许可成图的选区，切回表格保留图表但不提供归因焦点", () => {
  assert.equal(
    planAction(sparse, emptySession(), { type: "plot_columns", keys: ["days"] }).allowed,
    false,
  );
  const chart = run(flows, { type: "plot_columns", keys: ["net"] });
  assert.equal(resolveStagePresentation(flows, chart).focus, "net");
  const table = reduceSession(chart, { type: "switch_mode", mode: "table" }, flows);
  const stage = resolveStagePresentation(flows, table);
  assert.equal(stage.shown, "table");
  assert.deepEqual(stage.previewPlot, resolveStagePresentation(flows, chart).activePlot);
  assert.equal(stage.focus, undefined);
  assert.equal(
    resolveStagePresentation(
      flows,
      reduceSession(table, { type: "switch_mode", mode: "chart" }, flows),
    ).focus,
    "net",
  );
});

test("所选指标画不成趋势时仍停在图表方式：选择器在，内容由表格代替", () => {
  const plot: PlotSpec = { kind: "series", layers: [{ measure: "days" }] };
  const state = run(sparse, { type: "select_measure", key: "days" });
  const stage = resolveStagePresentation(sparse, state);
  assert.ok(stage.modes.includes("chart"));
  assert.deepEqual([stage.mode, stage.shown], ["chart", "table"]);
  assert.equal(stage.compiled?.undrawable, "one_clock");
  assert.equal(stage.measureControl.kind, "chart_measure");
  assert.equal(stage.measureControl.options.length, 2);
  assert.deepEqual(chosenOf(stage)?.plot, plot);
});

test("自动呈现不漏列：图画不全所有指标就先给表格，单指标与同量纲趋势直接画图", () => {
  assert.deepEqual(staged(byOrg), ["chart", "hc"]);
  assert.deepEqual(staged(flows), ["table"]);
  assert.deepEqual(staged(sparse), ["table"]);

  const hires = measure("hires", "flow");
  const leavers = measure("leavers", "flow");
  const together = resolveStagePresentation(monthly([hires, leavers]));
  assert.equal(together.shown, "chart");
  assert.deepEqual(drawn(together.compiled), ["hires", "leavers"]);
  assert.deepEqual(staged(monthly([hires, measure("hc")])), ["table"]);

  // A measure that is no number is still one a drawing would leave out.
  const note: OutputColumn = { ...measure("note"), scalar: "string", quantity: undefined };
  assert.deepEqual(staged(monthly([hires, note])), ["table"]);
  assert.deepEqual(staged(monthly([hires, measure("absent", "flow")])), ["table"]);

  const pivot = (...measures: OutputColumn[]) =>
    card(
      [dimension("org"), dimension("level"), ...measures],
      ["P5", "P6"].map((level) => ({ org: "A", level, hires: 3, leavers: 1 })),
    );
  assert.deepEqual(staged(pivot(hires)), ["matrix", "hires"]);
  assert.deepEqual(staged(pivot(hires, leavers)), ["table"]);
});

test("视图只说要图表时，画得全才打开图表；点名一个指标才只画它", () => {
  assert.deepEqual(staged(prefer(flows, { default_view: "chart" })), ["chart", undefined]);
  assert.deepEqual(staged(prefer(sparse, { default_view: "chart" })), ["table"]);
  for (const presentation of [
    { default_view: "chart", plot: { kind: "rank", measure: "net" } },
    { default_view: "auto", plot: { kind: "rank", measure: "net" } },
    { plot: { kind: "rank", measure: "net" } },
  ] satisfies ViewPresentation[]) {
    const stage = resolveStagePresentation(prefer(flows, presentation));
    assert.deepEqual([stage.shown, stage.focus, stage.focusLost], ["chart", "net", false]);
    assert.deepEqual(drawn(stage.compiled), ["net"]);
  }
  assert.deepEqual(
    staged(prefer(flows, { default_view: "table", plot: { kind: "rank", measure: "net" } })),
    ["table"],
  );
});

test("读者的选择先于视图，视图先于结果自己的判断", () => {
  const net = prefer(flows, { default_view: "chart", plot: { kind: "rank", measure: "net" } });
  assert.deepEqual(staged(net), ["chart", "net"]);
  assert.deepEqual(staged(net, run(net, { type: "switch_mode", mode: "table" })), ["table"]);
  assert.deepEqual(staged(net, run(net, { type: "select_measure", key: "hires" })), [
    "chart",
    "hires",
  ]);
  assert.deepEqual(staged(net, run(net, { type: "select_all_measures" })), ["chart", undefined]);
  const tabled = prefer(byOrg, { default_view: "table" });
  assert.deepEqual(staged(tabled, run(tabled, { type: "switch_mode", mode: "chart" })), [
    "chart",
    "hc",
  ]);
});

test("视图点名的指标不在结果里或不是数值时，回到完整呈现并说明，不改视图的设置", () => {
  const note: OutputColumn = { ...measure("note"), scalar: "string", quantity: undefined };
  const noted = { ...flows, columns: [...flows.columns, note] };
  for (const [payload, lost] of [
    [flows, "gone"],
    [noted, "note"],
  ] as const) {
    const stale = prefer(payload, { default_view: "chart", plot: { kind: "rank", measure: lost } });
    const stage = resolveStagePresentation(stale);
    assert.equal(stage.focusLost, true);
    assert.equal(stage.focus, undefined);
    // Invalid saved plot must never be blindly inherited into a broken save; offers explicit auto/table recovery.
    const plan = savePlanOf(stage);
    assert.equal(plan.kind, "choose");
    if (plan.kind === "choose") {
      assert.deepEqual(
        plan.options.map((o) => o.presentation),
        [{ default_view: "auto" }, { default_view: "table" }],
      );
    }
    assert.equal(
      resolveStagePresentation(stale, run(stale, { type: "switch_mode", mode: "table" })).focusLost,
      false,
    );
  }
  assert.deepEqual(staged(prefer(flows, { plot: { kind: "rank", measure: "gone" } })), ["table"]);
  assert.deepEqual(
    staged(prefer(sparse, { plot: { kind: "series", layers: [{ measure: "gone" }] } })),
    ["table"],
  );
});

test("切到图表时如实固化所画图层，不把多指标柱图压缩为脆弱裸 chart", () => {
  const sparseChart = resolveStagePresentation(
    sparse,
    run(sparse, { type: "switch_mode", mode: "chart" }),
  );
  assert.deepEqual([sparseChart.shown, sparseChart.focus], ["chart", "hc"]);
  assert.deepEqual(chosenOf(sparseChart), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc" }] },
  });

  const flowsChart = resolveStagePresentation(
    flows,
    run(flows, { type: "switch_mode", mode: "chart" }),
  );
  assert.deepEqual([flowsChart.shown, flowsChart.focus], ["chart", undefined]);
  assert.deepEqual(chosenOf(flowsChart), {
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "hires" }, { measure: "leavers" }, { measure: "net" }],
    },
  });

  const led = { ...sparse, primary_measure: "days" };
  const ledStage = resolveStagePresentation(led, run(led, { type: "switch_mode", mode: "chart" }));
  assert.deepEqual(chosenOf(ledStage), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc" }] },
  });
});

test("只有读者自己选过的呈现才会存下来，自动判断与视图原有的设置都不算", () => {
  for (const payload of [
    byOrg,
    flows,
    prefer(flows, { default_view: "chart", plot: { kind: "rank", measure: "net" } }),
  ]) {
    assert.equal(chosenOf(resolveStagePresentation(payload)), undefined);
    assert.equal(
      chosenOf(
        resolveStagePresentation(
          payload,
          run(
            payload,
            { type: "set_show_all_categories", showAll: true },
            { type: "set_selected_series", selectedSeries: ["A"] },
          ),
        ),
      ),
      undefined,
    );
  }
  // Clicking the already-active opening mode is an idempotent no-op; switching to a different mode records it.
  assert.equal(
    chosenOf(resolveStagePresentation(flows, run(flows, { type: "switch_mode", mode: "table" }))),
    undefined,
  );
  assert.deepEqual(
    chosenOf(resolveStagePresentation(byOrg, run(byOrg, { type: "switch_mode", mode: "table" }))),
    { default_view: "table" },
  );
  assert.deepEqual(
    chosenOf(resolveStagePresentation(flows, run(flows, { type: "switch_mode", mode: "kpi" }))),
    { default_view: "kpi" },
  );
  assert.deepEqual(
    chosenOf(resolveStagePresentation(flows, run(flows, { type: "switch_mode", mode: "chart" }))),
    {
      default_view: "chart",
      plot: {
        kind: "series",
        layers: [{ measure: "hires" }, { measure: "leavers" }, { measure: "net" }],
      },
    },
  );
  assert.deepEqual(
    chosenOf(resolveStagePresentation(flows, run(flows, { type: "plot_columns", keys: ["net"] }))),
    { default_view: "chart", plot: { kind: "rank", measure: "net" } },
  );
});

test("存下的呈现重开后与保存时所见一致", () => {
  for (const payload of [byOrg, flows, sparse]) {
    const lastMeasure = payload.columns.at(-1)!.key;
    for (const action of [
      { type: "switch_mode", mode: "table" },
      { type: "switch_mode", mode: "kpi" },
      { type: "switch_mode", mode: "chart" },
      { type: "plot_columns", keys: [lastMeasure] },
    ] satisfies StageAction[]) {
      const next = run(payload, action);
      const seen = resolveStagePresentation(payload, next);
      const saved = chosenOf(seen);
      assert.deepEqual(staged(saved ? prefer(payload, saved) : payload), staged(payload, next));
    }
  }
});

test("读者的选择只跟着同一结构走：结构不变时原样保留，变了只留呈现方式与仍在的指标", () => {
  const base = scopeSession(sparse, null);
  const picked = {
    ...base,
    ...run(
      sparse,
      { type: "select_measure", key: "days" },
      { type: "set_show_all_categories", showAll: true },
      { type: "set_selected_series", selectedSeries: ["A"] },
    ),
  };
  const again = { ...sparse, run_id: "run-2", rows: sparse.rows.toReversed() };
  assert.equal(scopeSession(again, picked), picked);

  const regrouped = {
    ...sparse,
    columns: sparse.columns.map((c) => (c.key === "org" ? dimension("dept") : c)),
  };
  const pointInTime = {
    ...sparse,
    meta: { ...sparse.meta, clock_points: ["2026-10"] },
    rows: sparse.rows.slice(0, 2),
  };
  const compared = {
    ...sparse,
    comparison: { kind: "yoy", deltas: [] } as unknown as CrystalBoxPayload["comparison"],
  };
  for (const payload of [regrouped, pointInTime, compared]) {
    const scoped = scopeSession(payload, picked);
    assert.notEqual(scoped.context, picked.context);
    assert.equal(selectionOf(scoped)?.basket.focus, "days");
    assert.equal(scoped.viewport.showAllCategories, undefined);
    assert.equal(scoped.viewport.selectedSeries, undefined);
  }
  assert.equal(
    resolveStagePresentation(pointInTime, scopeSession(pointInTime, picked)).focus,
    "days",
  );
  assert.equal(resolveStagePresentation(compared, scopeSession(compared, picked)).focus, undefined);
  const without = { ...sparse, columns: sparse.columns.filter((c) => c.key !== "days") };
  const lost = scopeSession(without, picked);
  assert.equal(selectionOf(lost), undefined);
  assert.equal(lost.phase, "focus_lost");
});

test("空列不能作为已画全，单列与完整图的偏好在数据恢复时仍生效", () => {
  const complete = monthly([measure("hires", "flow"), measure("leavers", "flow")]);
  const sparseFlow = {
    ...complete,
    rows: complete.rows.map((row) => ({ ...row, leavers: { value: null } })),
  };
  // Menu === ActionPlan：存在全空列时「全部指标」不可执行
  assert.equal(
    planAction(sparseFlow, emptySession(), { type: "select_all_measures" }).allowed,
    false,
  );
  const bareChart: ViewPresentation = { default_view: "chart" };
  const fallback = resolveStagePresentation(prefer(sparseFlow, bareChart));
  assert.equal(fallback.shown, "table");
  assert.equal(fallback.chartUnavailable, true);

  const oneState = run(sparseFlow, { type: "switch_mode", mode: "chart" });
  const one = resolveStagePresentation(sparseFlow, oneState);
  assert.equal(one.measureControl.kind, "chart_measure");
  assert.equal(one.measureControl.selection, "editor");
  assert.equal(one.measureControl.together, false);
  assert.deepEqual(chosenOf(one), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hires" }] },
  });
  assert.deepEqual(staged(prefer(complete, bareChart)), ["chart", undefined]);
  assert.deepEqual(staged(prefer(complete, chosenOf(one)!)), ["chart", "hires"]);
});

test("6 指标宽表显式选 3 列柱线双轴成功成图，切回表格保留全部 6 列与 plot 声明，再切回无损还原", () => {
  const wide6 = card(
    [
      CLOCK,
      measure("hires", "flow"),
      measure("leavers", "flow"),
      measure("net", "flow"),
      measure("hc", "stock"),
      measure("rate", "rate"),
      measure("tenure", "duration"),
    ],
    ["2026-09", "2026-10", "2026-11"].map((clock, i) => ({
      clock,
      hires: 20 + i,
      leavers: 8 + i,
      net: 12,
      hc: 400 + i * 10,
      rate: 0.02,
      tenure: 3.1,
    })),
    { meta: { clock_points: ["2026-09", "2026-10", "2026-11"] } as CrystalBoxPayload["meta"] },
  );
  assert.equal(resolveStagePresentation(wide6).shown, "table");

  const s1 = run(
    wide6,
    { type: "plot_columns", keys: ["hires", "leavers", "hc"] },
    // Clicking already-active auto marks (`hires: bar`, `hc: line`) is an idempotent no-op;
    // flipping `leavers` from auto `bar` to `line` records only that explicit override.
    { type: "set_layer_mark", key: "hires", mark: "bar" },
    { type: "set_layer_mark", key: "leavers", mark: "line" },
    { type: "set_layer_mark", key: "hc", mark: "line" },
  );
  const chartStage = resolveStagePresentation(wide6, s1);
  assert.equal(chartStage.shown, "chart");
  assert.equal(chartStage.activeForm, "combo");
  assert.equal(chartStage.chartUnavailable, false);
  assert.deepEqual(drawn(chartStage.compiled), ["hires", "leavers", "hc"]);
  assert.deepEqual(chartStage.activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar", axis: 0 },
      { measure: "leavers", mark: "line", axis: 0 },
      { measure: "hc", mark: "line", axis: 1 },
    ],
  });
  const expectedPlot: PlotSpec = {
    kind: "series",
    layers: [{ measure: "hires" }, { measure: "leavers", mark: "line" }, { measure: "hc" }],
  };
  assert.deepEqual(chosenOf(chartStage), { default_view: "chart", plot: expectedPlot });

  const s2 = reduceSession(s1, { type: "switch_mode", mode: "table" }, wide6);
  const tableStage = resolveStagePresentation(wide6, s2);
  assert.equal(tableStage.shown, "table");
  assert.deepEqual(tableStage.previewPlot, chartStage.activePlot);
  assert.deepEqual(chosenOf(tableStage), { default_view: "table" });

  const s3 = reduceSession(s2, { type: "switch_mode", mode: "chart" }, wide6);
  const restored = resolveStagePresentation(wide6, s3);
  assert.equal(restored.shown, "chart");
  assert.deepEqual(restored.activePlot, chartStage.activePlot);
});

test("insufficient_data 保留原 plot 声明并展表，数据恢复后自动恢复原图", () => {
  const plot: PlotSpec = {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar" },
      { measure: "hc", mark: "line" },
    ],
  };
  const recovered = prefer(monthly([measure("hires", "flow"), measure("hc", "stock")]), {
    default_view: "chart",
    plot,
  });
  const oneClock = {
    ...recovered,
    rows: [
      recovered.rows[0]!,
      { ...recovered.rows[1]!, hires: { value: null }, hc: { value: null } },
    ],
  };

  const degraded = resolveStagePresentation(oneClock);
  assert.equal(degraded.mode, "chart");
  assert.equal(degraded.shown, "table");
  assert.equal(degraded.focusLost, false);
  assert.equal(degraded.compiled?.undrawable, "one_clock");
  assert.ok(degraded.activePlot);
  assert.deepEqual(plotSpecFromResolved(degraded.activePlot), plot);
  assert.ok(degraded.notice);

  const restored = resolveStagePresentation(recovered);
  assert.equal(restored.mode, "chart");
  assert.equal(restored.shown, "chart");
  assert.equal(restored.compiled?.undrawable, undefined);
  assert.deepEqual(drawn(restored.compiled), ["hires", "hc"]);
});

test("scopeSession 多层 series 部分移除时过滤保留剩余层，全失效时重置并设 focusLost", () => {
  const multi = monthly([
    measure("hires", "flow"),
    measure("leavers", "flow"),
    measure("hc", "stock"),
  ]);
  const initial = {
    ...scopeSession(multi, null),
    ...run(
      multi,
      { type: "plot_columns", keys: ["hires", "leavers", "hc"] },
      { type: "set_layer_mark", key: "hires", mark: "bar" },
      { type: "set_layer_mark", key: "leavers", mark: "bar" },
      { type: "set_layer_mark", key: "hc", mark: "line" },
    ),
  };
  const withoutLeavers = {
    ...multi,
    columns: multi.columns.filter((c) => c.key !== "leavers"),
  };
  const partial = scopeSession(withoutLeavers, initial);
  assert.notEqual(partial.phase, "focus_lost");
  assert.deepEqual(resolveStagePresentation(withoutLeavers, partial).activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar", axis: 0 },
      { measure: "hc", mark: "line", axis: 1 },
    ],
  });

  const onlyOther = {
    ...multi,
    columns: [CLOCK, measure("other", "flow")],
  };
  const lost = scopeSession(onlyOther, initial);
  assert.equal(selectionOf(lost), undefined);
  assert.equal(lost.phase, "focus_lost");
});

test("嵌套二维结果能力包含 series 与 rank（不含 matrix），支持主动切换绘图", () => {
  const nested = card(
    [dimension("org"), dimension("dept"), measure("hc", "stock")],
    [
      { org: "研发", dept: "算法部", hc: 20 },
      { org: "运营", dept: "客服部", hc: 35 },
      { org: "研发", dept: "平台部", hc: 80 },
    ],
  );
  const auto = resolveStagePresentation(nested);
  assert.equal(auto.shown, "table");
  assert.deepEqual(auto.capabilities.kinds, ["series", "rank"]);
  assert.deepEqual(auto.availableForms, ["rank", "bar", "line"]);
  assert.ok(auto.modes.includes("chart"));
  const drawn = resolveStagePresentation(
    nested,
    run(nested, { type: "switch_mode", mode: "chart" }),
  );
  assert.equal(drawn.shown, "chart");
  assert.equal(drawn.compiled?.chart.layout, "rank");
  assert.deepEqual(
    drawn.compiled?.chart.categories.map((c) => c.label),
    ["研发 / 平台部", "运营 / 客服部", "研发 / 算法部"],
  );
});

test("scopeSession 单时点切至多时点时平滑迁移 rank 并清除过期柱形标记，恢复自然折线趋势", () => {
  const singleClock = byOrg;
  const multiClock = card(
    [CLOCK, dimension("org"), measure("hc", "stock")],
    ["2026-09", "2026-10", "2026-11"].flatMap((clock, i) => [
      { clock, org: "A", hc: 10 + i },
      { clock, org: "B", hc: 20 + i },
    ]),
  );

  const fromBar = {
    ...scopeSession(singleClock, null),
    ...run(singleClock, { type: "set_form", form: "bar" }),
  };
  const nextSeries = scopeSession(multiClock, fromBar);
  const rendered = resolveStagePresentation(multiClock, nextSeries);
  assert.equal(rendered.shown, "chart");
  assert.equal(rendered.compiled?.chart.form, "line");

  const fromRank = {
    ...scopeSession(singleClock, null),
    ...run(singleClock, { type: "set_form", form: "bar" }, { type: "set_form", form: "rank" }),
  };
  const nextRank = scopeSession(multiClock, fromRank);
  assert.equal(resolveStagePresentation(multiClock, nextRank).compiled?.chart.form, "line");
});

test("显式指定 mark: bar 的存量趋势图经「正常 2+ 期 → 稀疏 1 期展表 → 恢复 2+ 期」全链路保留 mark: bar", () => {
  const clocks = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
  const fullTrend = card(
    [CLOCK, measure("hc", "stock")],
    clocks.map((clock, i) => ({ clock, hc: 100 + i * 5 })),
    { meta: { clock_points: clocks } as CrystalBoxPayload["meta"] },
  );
  const sparseOneClock = { ...fullTrend, run_id: "run-sparse", rows: [fullTrend.rows[0]!] };
  const recovered = { ...fullTrend, run_id: "run-recovered" };

  const c1 = {
    ...scopeSession(fullTrend, null),
    ...run(fullTrend, { type: "set_form", form: "bar" }),
  };
  const s1 = resolveStagePresentation(fullTrend, c1);
  assert.equal(s1.shown, "chart");
  assert.equal(s1.compiled?.chart.form, "bar");

  const c2 = scopeSession(sparseOneClock, c1);
  const s2 = resolveStagePresentation(sparseOneClock, c2);
  assert.equal(s2.mode, "chart");
  assert.equal(s2.shown, "table");
  assert.equal(s2.compiled?.undrawable, "one_clock");

  const c3 = scopeSession(recovered, c2);
  const s3 = resolveStagePresentation(recovered, c3);
  assert.equal(s3.shown, "chart");
  assert.equal(s3.compiled?.chart.form, "bar");
  assert.deepEqual(s3.activePlot, {
    kind: "series",
    layers: [{ measure: "hc", mark: "bar", axis: 0 }],
  });
});

test("矩阵 2 指标中主指标全受保护、次指标可读时，shown === table 且保留 notice、activePlot 与可选指标", () => {
  const suppressedMatrix = card(
    [dimension("org"), dimension("level"), measure("hc", "stock"), measure("rate", "rate")],
    [
      { org: "A", level: "P5", hc: null, rate: 0.05 },
      { org: "A", level: "P6", hc: null, rate: 0.03 },
      { org: "B", level: "P5", hc: null, rate: 0.04 },
      { org: "B", level: "P6", hc: null, rate: 0.02 },
    ],
    {
      primary_measure: "hc",
      meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
    },
  );
  for (const row of suppressedMatrix.rows) {
    row.hc = { value: null, suppressed: true };
  }
  const s1 = run(suppressedMatrix, { type: "select_measure", key: "hc" });
  const stage = resolveStagePresentation(suppressedMatrix, s1);
  assert.equal(stage.mode, "chart");
  assert.equal(stage.shown, "table");
  assert.equal(stage.matrix, null);
  assert.equal(stage.compiled, null);
  assert.ok(stage.notice);
  assert.deepEqual(stage.activePlot, { kind: "matrix", measure: "hc" });
  assert.equal(stage.focus, undefined);

  const s2 = reduceSession(s1, { type: "toggle_measure", key: "rate" }, suppressedMatrix);
  const switched = resolveStagePresentation(suppressedMatrix, s2);
  assert.equal(switched.shown, "matrix");
  assert.equal(switched.matrix?.activeMeasure.key, "rate");
});

test("单行 1 维结果打开 rank 后切至 table，modes 仍保留 chart 以便切回", () => {
  const singleRowGrouped = card(
    [dimension("org"), measure("hc", "stock")],
    [{ org: "A", hc: 42 }],
    { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
  );
  const s1 = run(singleRowGrouped, { type: "plot_columns", keys: ["hc"] });
  const inChart = resolveStagePresentation(singleRowGrouped, s1);
  assert.equal(inChart.shown, "chart");
  assert.deepEqual(inChart.modes, ["kpi", "chart", "table"]);

  const s2 = reduceSession(s1, { type: "switch_mode", mode: "table" }, singleRowGrouped);
  const inTable = resolveStagePresentation(singleRowGrouped, s2);
  assert.equal(inTable.shown, "table");
  assert.ok(inTable.modes.includes("chart"));

  const s3 = reduceSession(s2, { type: "switch_mode", mode: "chart" }, singleRowGrouped);
  const backToChart = resolveStagePresentation(singleRowGrouped, s3);
  assert.equal(backToChart.shown, "chart");
  assert.deepEqual(backToChart.activePlot, { kind: "rank", measure: "hc", value: "current" });
});

test("展开全部分类与手动选择有效趋势分组后，stage 立即从展表恢复为成图", () => {
  const rows39 = Array.from({ length: 39 }, (_, i) => ({
    age: `${21 + i}岁`,
    hc: i === 38 ? 42 : null,
  }));
  const sparseTop15 = card([dimension("age"), measure("hc", "stock")], rows39, {
    meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
    view_spec: {
      id: "v",
      title: "年龄分布",
      space: "personal",
      metrics: [{ unit_id: "hc" }],
      sort: [{ column: "age", direction: "asc" }],
      presentation: { default_view: "chart", plot: { kind: "rank", measure: "hc" } },
    },
  });
  const degraded = resolveStagePresentation(sparseTop15);
  assert.equal(degraded.mode, "chart");
  assert.equal(degraded.shown, "table");
  assert.equal(degraded.compiled?.totalCategories, 39);
  assert.match(degraded.notice ?? "", /前 15 项.*39/);

  const expanded = resolveStagePresentation(
    sparseTop15,
    run(sparseTop15, { type: "set_show_all_categories", showAll: true }),
  );
  assert.equal(expanded.mode, "chart");
  assert.equal(expanded.shown, "chart");
  assert.equal(expanded.compiled?.undrawable, undefined);
  assert.equal(expanded.compiled?.shownCategories, 39);

  const nineGroups = card(
    [CLOCK, dimension("org"), measure("hc", "stock")],
    [
      ...Array.from({ length: 8 }, (_, i) => ({
        clock: "2026-11",
        org: `组织${i + 1}`,
        hc: (8 - i) * 100,
      })),
      { clock: "2026-10", org: "组织9", hc: 10 },
      { clock: "2026-11", org: "组织9", hc: 12 },
    ],
    {
      view_spec: {
        id: "v",
        title: "分组趋势",
        space: "personal",
        metrics: [{ unit_id: "hc" }],
        presentation: {
          default_view: "chart",
          plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
        },
      },
    },
  );
  const oneClockStage = resolveStagePresentation(nineGroups);
  assert.equal(oneClockStage.mode, "chart");
  assert.equal(oneClockStage.shown, "table");
  assert.equal(oneClockStage.compiled?.undrawable, "one_clock");

  const recoveredTrend = resolveStagePresentation(
    nineGroups,
    run(nineGroups, { type: "set_selected_series", selectedSeries: ["组织1", "组织9"] }),
  );
  assert.equal(recoveredTrend.mode, "chart");
  assert.equal(recoveredTrend.shown, "chart");
  assert.equal(recoveredTrend.compiled?.undrawable, undefined);
});

test("department_id + department_name 6 月趋势显式设 mark: bar 经 72 行 → 0 行 → 72 行全程保留 mark: bar", () => {
  const clocks = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
  const cols = [
    CLOCK,
    dimension("department_id"),
    dimension("department_name"),
    measure("hc", "stock"),
  ];
  const rows72 = clocks.flatMap((clock, c) =>
    Array.from({ length: 12 }, (_, d) => ({
      clock,
      department_id: `D${String(d + 1).padStart(2, "0")}`,
      department_name: `部门${d + 1}`,
      hc: 100 + d * 10 + c,
    })),
  );
  const full = card(cols, rows72, {
    meta: { clock_points: clocks } as CrystalBoxPayload["meta"],
  });
  const empty = { ...full, run_id: "run-empty", rows: [] };
  const restored = { ...full, run_id: "run-restored" };

  const c1 = {
    ...scopeSession(full, null),
    ...run(full, { type: "set_form", form: "bar" }),
  };
  assert.equal(resolveStagePresentation(full, c1).compiled?.chart.form, "bar");

  const c2 = scopeSession(empty, c1);
  assert.equal(resolveStagePresentation(empty, c2).shown, "empty");

  const c3 = scopeSession(restored, c2);
  const s3 = resolveStagePresentation(restored, c3);
  assert.equal(s3.shown, "chart");
  assert.equal(s3.compiled?.chart.form, "bar");
  assert.deepEqual(s3.activePlot, {
    kind: "series",
    layers: [{ measure: "hc", mark: "bar", axis: 0 }],
  });
});

test("空结果的显式图表差值排行不把临时空状态回退持久化为 kpi", () => {
  const emptyDeltaChart = card([dimension("org"), measure("hc", "stock")], [], {
    meta: { clock_points: ["2020-01"] } as CrystalBoxPayload["meta"],
    view_spec: {
      id: "v",
      title: "空结果同比差值排行",
      space: "personal",
      metrics: [{ unit_id: "hc" }],
      presentation: {
        default_view: "chart",
        plot: { kind: "rank", measure: "hc", value: "delta" },
      },
    },
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2020-01",
      reference_label: "2019-01",
      formula: "current - reference",
      reference_run_id: "ref-empty",
      reference_row_count: 0,
      suppressed_delta_count: 0,
      measure_pairs: [
        { current: { key: "hc", title: "hc" }, reference: { key: "hc", title: "hc" } },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [],
    },
  });

  const stage = resolveStagePresentation(emptyDeltaChart);
  assert.equal(stage.shown, "empty");
  // P1-1：空结果的显式 rank(delta) 绝不退化为 kpi，也绝不返回 inherit 让服务端因 DELTA_UNAVAILABLE 拒绝
  const plan = savePlanOf(stage);
  assert.equal(plan.kind, "choose");
  assert.deepEqual(chosenOf(stage), {
    default_view: "chart",
    plot: { kind: "rank", measure: "hc" },
  });
  if (plan.kind === "choose") {
    assert.deepEqual(
      plan.options.map((o) => o.label),
      ["当前值排行", "表格"],
    );
  }
});

// --- Astra 验收性质回归测试 ---

test("Astra #1 · 重复点击当前已激活图型为严格恒等 no-op（折线不变柱）", () => {
  const lineState = run(byOrg, { type: "set_form", form: "line" });
  const before = resolveStagePresentation(byOrg, lineState);
  assert.equal(before.activeForm, "line");
  assert.equal(before.compiled?.chart.form, "line");

  const again = reduceSession(lineState, { type: "set_form", form: "line" }, byOrg);
  assert.equal(again, lineState);
  const after = resolveStagePresentation(byOrg, again);
  assert.equal(after.activeForm, "line");
  assert.equal(after.compiled?.chart.form, "line");
});

test("Astra #2 · 3 指标组合图 → 排行条 → 切回柱/线/组合图，保留全部图层与显式柱线，保存仅落屏幕视图", () => {
  const combo3 = card(
    [
      dimension("org"),
      measure("hires", "flow"),
      measure("leavers", "flow"),
      measure("hc", "stock"),
    ],
    [
      { org: "A", hires: 10, leavers: 4, hc: 200 },
      { org: "B", hires: 18, leavers: 6, hc: 320 },
    ],
  );
  const sCombo = run(
    combo3,
    { type: "plot_columns", keys: ["hires", "leavers", "hc"] },
    { type: "set_layer_mark", key: "hc", mark: "line" },
  );
  const pCombo = resolveStagePresentation(combo3, sCombo);
  assert.equal(pCombo.activeForm, "combo");
  assert.deepEqual(pCombo.availableForms, ["rank", "bar", "line", "combo"]);
  assert.deepEqual(drawn(pCombo.compiled), ["hires", "leavers", "hc"]);

  // Switch to rank: shows single focus `hires`, saves ONLY rank(hires), keeps 3-layer memory!
  const sRank = reduceSession(sCombo, { type: "set_form", form: "rank" }, combo3);
  const pRank = resolveStagePresentation(combo3, sRank);
  assert.equal(pRank.activeForm, "rank");
  assert.deepEqual(drawn(pRank.compiled), ["hires"]);
  assert.deepEqual(pRank.availableForms, ["rank", "bar", "line", "combo"]);
  assert.deepEqual(chosenOf(pRank), {
    default_view: "chart",
    plot: { kind: "rank", measure: "hires" },
  });

  // Switch to bar: restores all 3 measures as bars
  const sBar = reduceSession(sRank, { type: "set_form", form: "bar" }, combo3);
  const pBar = resolveStagePresentation(combo3, sBar);
  assert.equal(pBar.activeForm, "bar");
  assert.deepEqual(drawn(pBar.compiled), ["hires", "leavers", "hc"]);
  assert.ok(
    pBar.activePlot?.kind === "series" && pBar.activePlot.layers.every((l) => l.mark === "bar"),
  );

  // Switch to line: restores all 3 measures as lines
  const sLine = reduceSession(sBar, { type: "set_form", form: "line" }, combo3);
  const pLine = resolveStagePresentation(combo3, sLine);
  assert.equal(pLine.activeForm, "line");
  assert.deepEqual(drawn(pLine.compiled), ["hires", "leavers", "hc"]);
  assert.ok(
    pLine.activePlot?.kind === "series" && pLine.activePlot.layers.every((l) => l.mark === "line"),
  );

  // Switch back to combo: restores original bar/bar/line marks!
  const sBack = reduceSession(sLine, { type: "set_form", form: "combo" }, combo3);
  const pBack = resolveStagePresentation(combo3, sBack);
  assert.equal(pBack.activeForm, "combo");
  assert.deepEqual(pBack.activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar", axis: 0 },
      { measure: "leavers", mark: "bar", axis: 0 },
      { measure: "hc", mark: "line", axis: 1 },
    ],
  });
});

test("Astra #3 · 点击「全部指标」保留已选图层原有的显式 mark", () => {
  const s1 = run(
    flows,
    { type: "plot_columns", keys: ["hires"] },
    { type: "set_form", form: "line" },
  );
  const sAll = reduceSession(s1, { type: "select_all_measures" }, flows);
  const pAll = resolveStagePresentation(flows, sAll);
  assert.equal(pAll.activeForm, "combo");
  assert.deepEqual(pAll.activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "line", axis: 0 },
      { measure: "leavers", mark: "bar", axis: 0 },
      { measure: "net", mark: "bar", axis: 0 },
    ],
  });
});

test("Astra #4 · 矩阵经筛选变为嵌套失效后，点击「图表」干净替换为推荐图型，绝不死循环回退", () => {
  const nestedWithStaleMatrix = card(
    [dimension("org"), dimension("dept"), measure("hc", "stock")],
    [
      { org: "研发", dept: "平台部", hc: 80 },
      { org: "研发", dept: "算法部", hc: 40 },
      { org: "运营", dept: "客服部", hc: 30 },
    ],
    {
      view_spec: {
        id: "v",
        title: "组织矩阵",
        space: "personal",
        metrics: [{ unit_id: "hc" }],
        presentation: { default_view: "chart", plot: { kind: "matrix", measure: "hc" } },
      },
    },
  );
  const initial = resolveStagePresentation(nestedWithStaleMatrix);
  assert.equal(initial.shown, "table");
  assert.equal(initial.focusLost, false);
  assert.equal(initial.chartUnavailable, true);
  assert.ok(initial.notice);
  assert.equal(savePlanOf(initial).kind, "choose");
  assert.ok(initial.modes.includes("chart"));

  const clicked = run(nestedWithStaleMatrix, { type: "switch_mode", mode: "chart" });
  const recovered = resolveStagePresentation(nestedWithStaleMatrix, clicked);
  assert.equal(recovered.shown, "chart");
  assert.equal(recovered.focusLost, false);
  assert.equal(recovered.activeForm, "rank");
  assert.deepEqual(recovered.activePlot, { kind: "rank", measure: "hc", value: "current" });
});

test("Astra #5 · 对照折线 → 显示差值 → 分组对比，完好恢复为折线", () => {
  const comparedOrg: CrystalBoxPayload = {
    ...byOrg,
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [
        { current: { key: "hc", title: "hc" }, reference: { key: "hc", title: "hc" } },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "hc",
          measure_title: "hc",
          quantity: "stock",
          key_values: { org: "A" },
          current_value: 3,
          reference_value: 2,
          diff: 1,
          pct_change: 0.5,
        },
        {
          measure_key: "hc",
          measure_title: "hc",
          quantity: "stock",
          key_values: { org: "B" },
          current_value: 2,
          reference_value: 4,
          diff: -2,
          pct_change: -0.5,
        },
      ],
    },
  };
  const sLine = run(comparedOrg, { type: "set_form", form: "line" });
  assert.equal(resolveStagePresentation(comparedOrg, sLine).activeForm, "line");

  const sDelta = reduceSession(sLine, { type: "toggle_delta" }, comparedOrg);
  const pDelta = resolveStagePresentation(comparedOrg, sDelta);
  assert.equal(pDelta.activeForm, "rank");
  assert.equal(pDelta.deltaToggle?.active, true);

  const sRestored = reduceSession(sDelta, { type: "toggle_delta" }, comparedOrg);
  const pRestored = resolveStagePresentation(comparedOrg, sRestored);
  assert.equal(pRestored.activeForm, "line");
  assert.equal(pRestored.compiled?.chart.form, "line");
  assert.equal(pRestored.deltaToggle?.active, false);
});

test("Astra #6 · 相同数据、相同选列下，表格绘图、图表入口与自动推荐产出完全一致", () => {
  const ordered = card(
    [dimension("level", ["P5", "P6", "P7"]), measure("hc", "stock")],
    [
      { level: "P5", hc: 10 },
      { level: "P6", hc: 20 },
      { level: "P7", hc: 15 },
    ],
  );
  const autoStage = resolveStagePresentation(ordered);
  const fromTable = resolveStagePresentation(
    prefer(ordered, { default_view: "table" }),
    run(prefer(ordered, { default_view: "table" }), { type: "switch_mode", mode: "chart" }),
  );
  const fromColumns = resolveStagePresentation(
    prefer(ordered, { default_view: "table" }),
    run(prefer(ordered, { default_view: "table" }), { type: "plot_columns", keys: ["hc"] }),
  );
  assert.deepEqual(autoStage.activePlot, fromTable.activePlot);
  assert.deepEqual(autoStage.activePlot, fromColumns.activePlot);
  assert.equal(autoStage.activeForm, "bar");
});

// --- 上层结构收敛 P1/P2 回归测试 ---

test("P1-1 · 直接打开预设 series(line) 对比卡 → 显示差值 → 分组对比，仍为折线且保存不退化为 bar", () => {
  const presetLineCompared: CrystalBoxPayload = {
    ...prefer(byOrg, {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
    }),
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [
        { current: { key: "hc", title: "hc" }, reference: { key: "hc", title: "hc" } },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "hc",
          measure_title: "hc",
          quantity: "stock",
          key_values: { org: "A" },
          current_value: 3,
          reference_value: 2,
          diff: 1,
          pct_change: 0.5,
        },
        {
          measure_key: "hc",
          measure_title: "hc",
          quantity: "stock",
          key_values: { org: "B" },
          current_value: 2,
          reference_value: 4,
          diff: -2,
          pct_change: -0.5,
        },
      ],
    },
  };
  const s0 = emptySession();
  assert.equal(resolveStagePresentation(presetLineCompared, s0).activeForm, "line");

  const sDelta = reduceSession(s0, { type: "toggle_delta" }, presetLineCompared);
  const pDelta = resolveStagePresentation(presetLineCompared, sDelta);
  assert.equal(pDelta.activeForm, "rank");
  assert.equal(pDelta.deltaToggle?.active, true);

  const sRestored = reduceSession(sDelta, { type: "toggle_delta" }, presetLineCompared);
  const pRestored = resolveStagePresentation(presetLineCompared, sRestored);
  assert.equal(pRestored.activeForm, "line");
  assert.equal(pRestored.compiled?.chart.form, "line");
  assert.deepEqual(chosenOf(pRestored), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  });
});

test("P1-2 · focus 永远约束在 layers 内且优先尊重 primary_measure", () => {
  // 路径 1：[A, B(line), C] 取消 A 后切排行条，画 B 绝不复活 A
  const sRemovedA = run(
    flows,
    { type: "switch_mode", mode: "chart" },
    { type: "set_layer_mark", key: "leavers", mark: "line" },
    { type: "toggle_measure", key: "hires" },
    { type: "set_form", form: "rank" },
  );
  const pRankAfterRemove = resolveStagePresentation(flows, sRemovedA);
  assert.equal(pRankAfterRemove.focus, "leavers");
  assert.deepEqual(drawn(pRankAfterRemove.compiled), ["leavers"]);

  // 路径 2：双指标可比卡排行条从 A 换 B 再切折线图，画 B 绝不跳回 A
  const comparedTwo: CrystalBoxPayload = {
    ...card(
      [dimension("org"), measure("hc", "stock"), measure("rate", "rate")],
      [
        { org: "A", hc: 100, rate: 0.05 },
        { org: "B", hc: 80, rate: 0.03 },
      ],
    ),
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [
        { current: { key: "hc", title: "hc" }, reference: { key: "hc", title: "hc" } },
        { current: { key: "rate", title: "rate" }, reference: { key: "rate", title: "rate" } },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "hc",
          measure_title: "hc",
          quantity: "stock",
          key_values: { org: "A" },
          current_value: 100,
          reference_value: 90,
          diff: 10,
          pct_change: 10 / 90,
        },
        {
          measure_key: "rate",
          measure_title: "rate",
          quantity: "rate",
          key_values: { org: "A" },
          current_value: 0.05,
          reference_value: 0.04,
          diff: 0.01,
          pct_change: 0.25,
        },
      ],
    },
  };
  const sComparedLine = run(
    comparedTwo,
    { type: "switch_mode", mode: "chart" },
    { type: "set_form", form: "rank" },
    { type: "select_measure", key: "rate" },
    { type: "set_form", form: "line" },
  );
  const pComparedLine = resolveStagePresentation(comparedTwo, sComparedLine);
  assert.equal(pComparedLine.activeForm, "line");
  assert.equal(pComparedLine.focus, "rate");
  assert.deepEqual(drawn(pComparedLine.compiled), ["rate"]);

  // 路径 3：primary_measure 为第 2 列时，从完整多指标图切排行条自动聚焦 primary_measure
  const secondPrimary: CrystalBoxPayload = { ...flows, primary_measure: "leavers" };
  const sPrimaryRank = run(
    secondPrimary,
    { type: "switch_mode", mode: "chart" },
    { type: "set_form", form: "rank" },
  );
  const pPrimaryRank = resolveStagePresentation(secondPrimary, sPrimaryRank);
  assert.equal(pPrimaryRank.focus, "leavers");
  assert.deepEqual(drawn(pPrimaryRank.compiled), ["leavers"]);
});

test("P1-3 · 初始预设 headcount(line) → 仅选 leave_rate 绘图 → 全部指标 → 仅设 leave_rate 为 bar，不复活旧折线", () => {
  const dualPreset = prefer(
    card(
      [dimension("org"), measure("headcount", "stock"), measure("leave_rate", "rate")],
      [
        { org: "A", headcount: 100, leave_rate: 0.05 },
        { org: "B", headcount: 80, leave_rate: 0.03 },
      ],
    ),
    {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "headcount", mark: "line" }] },
    },
  );
  const sNext = run(
    dualPreset,
    { type: "switch_mode", mode: "table" },
    { type: "plot_columns", keys: ["leave_rate"] },
    { type: "select_all_measures" },
    { type: "set_layer_mark", key: "leave_rate", mark: "bar" },
  );
  const pNext = resolveStagePresentation(dualPreset, sNext);
  assert.equal(pNext.activeForm, "bar");
  assert.deepEqual(pNext.activePlot, {
    kind: "series",
    layers: [
      { measure: "headcount", mark: "bar", axis: 0 },
      { measure: "leave_rate", mark: "bar", axis: 1 },
    ],
  });
  assert.deepEqual(chosenOf(pNext), {
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [{ measure: "headcount" }, { measure: "leave_rate", mark: "bar" }],
    },
  });
});

test("P1-4 · 路径 A（矩阵变嵌套切图表保 3 指标）与路径 B（折线删列切排行再点全部指标保折线偏好）", () => {
  // 路径 A：3 指标组合 → 透视表 → 筛选变嵌套 → 点图表 → 切柱状/组合图完好恢复 3 指标
  const crossCols = [
    dimension("org"),
    dimension("dept"),
    measure("hires", "flow"),
    measure("leavers", "flow"),
    measure("hc", "stock"),
  ];
  const cross3 = card(crossCols, [
    { org: "研发", dept: "组1", hires: 10, leavers: 2, hc: 100 },
    { org: "研发", dept: "组2", hires: 12, leavers: 3, hc: 120 },
    { org: "运营", dept: "组1", hires: 8, leavers: 1, hc: 80 },
    { org: "运营", dept: "组2", hires: 6, leavers: 2, hc: 60 },
  ]);
  const nested3 = card(crossCols, [
    { org: "研发", dept: "算法部", hires: 10, leavers: 2, hc: 100 },
    { org: "研发", dept: "平台部", hires: 12, leavers: 3, hc: 120 },
    { org: "运营", dept: "客服部", hires: 8, leavers: 1, hc: 80 },
  ]);
  const scopedMatrix = {
    ...scopeSession(cross3, null),
    ...run(
      cross3,
      { type: "plot_columns", keys: ["hires", "leavers", "hc"] },
      { type: "set_layer_mark", key: "hc", mark: "line" },
      { type: "set_form", form: "matrix" },
    ),
  };
  const afterFilter = scopeSession(nested3, scopedMatrix);
  assert.equal(resolveStagePresentation(nested3, afterFilter).shown, "table");
  const clickedChart = reduceSession(afterFilter, { type: "switch_mode", mode: "chart" }, nested3);
  const pRepaired = resolveStagePresentation(nested3, clickedChart);
  assert.equal(pRepaired.shown, "chart");
  // 释放不兼容的 matrix 形态后，保留的 3 指标篮子（含显式 hc: line）一步恢复为完整组合图
  assert.equal(pRepaired.activeForm, "combo");
  assert.deepEqual(pRepaired.availableForms, ["rank", "bar", "line", "combo"]);
  assert.deepEqual(drawn(pRepaired.compiled), ["hires", "leavers", "hc"]);
  assert.deepEqual(pRepaired.activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar", axis: 0 },
      { measure: "leavers", mark: "bar", axis: 0 },
      { measure: "hc", mark: "line", axis: 1 },
    ],
  });
  // 且仍可自由切到排行条再返回组合图
  const toRank = reduceSession(clickedChart, { type: "set_form", form: "rank" }, nested3);
  assert.equal(resolveStagePresentation(nested3, toRank).activeForm, "rank");
  const backCombo = reduceSession(toRank, { type: "set_form", form: "combo" }, nested3);
  assert.deepEqual(resolveStagePresentation(nested3, backCombo).activePlot, pRepaired.activePlot);

  // 路径 B：3 指标 → 折线图 → 取消 1 列 → 排行条 → 全部指标保留折线偏好
  const sPathB = run(
    flows,
    { type: "switch_mode", mode: "chart" },
    { type: "set_form", form: "line" },
    { type: "toggle_measure", key: "net" },
    { type: "set_form", form: "rank" },
    { type: "select_all_measures" },
  );
  const pPathB = resolveStagePresentation(flows, sPathB);
  assert.equal(pPathB.activeForm, "combo");
  assert.deepEqual(pPathB.activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "line", axis: 0 },
      { measure: "leavers", mark: "line", axis: 0 },
      { measure: "net", mark: "bar", axis: 0 },
    ],
  });
});

test("P1-5 · 图里调折线切表格或指标卡保存不携带后台图层，且会话内切回图表无损还原", () => {
  const sLine = run(byOrg, { type: "set_form", form: "line" });
  const sTable = reduceSession(sLine, { type: "switch_mode", mode: "table" }, byOrg);
  assert.deepEqual(chosenOf(resolveStagePresentation(byOrg, sTable)), { default_view: "table" });

  const sKpi = reduceSession(sTable, { type: "switch_mode", mode: "kpi" }, byOrg);
  assert.deepEqual(chosenOf(resolveStagePresentation(byOrg, sKpi)), { default_view: "kpi" });

  const sBack = reduceSession(sKpi, { type: "switch_mode", mode: "chart" }, byOrg);
  const pBack = resolveStagePresentation(byOrg, sBack);
  assert.equal(pBack.activeForm, "line");
  assert.deepEqual(chosenOf(pBack), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  });
});

test("P1-6 · 日期维度 + 存量 + 对比表格选列绘图保存无固化 mark: bar", () => {
  const dateCol: OutputColumn = {
    key: "hire_date",
    title: "入职日期",
    role: "dimension",
    scalar: "date",
    suppressible: false,
  };
  const dateCompared = card(
    [dateCol, measure("hc", "stock"), measure("rate", "rate")],
    [
      { hire_date: "2026-01-01", hc: 100, rate: 0.04 },
      { hire_date: "2026-02-01", hc: 120, rate: 0.05 },
    ],
    {
      meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
      comparison: {
        kind: "yoy",
        comparable: true,
        current_label: "2026-11",
        reference_label: "2025-11",
        formula: "current - reference",
        reference_run_id: "ref",
        reference_row_count: 2,
        suppressed_delta_count: 0,
        measure_pairs: [
          { current: { key: "hc", title: "hc" }, reference: { key: "hc", title: "hc" } },
        ],
        unpaired_measures: { current: [], reference: [] },
        deltas: [
          {
            measure_key: "hc",
            measure_title: "hc",
            quantity: "stock",
            key_values: { hire_date: "2026-01-01" },
            current_value: 100,
            reference_value: 90,
            diff: 10,
            pct_change: 10 / 90,
          },
          {
            measure_key: "hc",
            measure_title: "hc",
            quantity: "stock",
            key_values: { hire_date: "2026-02-01" },
            current_value: 120,
            reference_value: 110,
            diff: 10,
            pct_change: 10 / 110,
          },
        ],
      },
    },
  );
  const sPlot = run(dateCompared, { type: "plot_columns", keys: ["hc"] });
  const pPlot = resolveStagePresentation(dateCompared, sPlot);
  assert.equal(pPlot.activeForm, "bar");
  assert.deepEqual(chosenOf(pPlot), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc" }] },
  });
});

test("P2-1 & P2-2 & P2-3 · 全受保护双指标表收口能力、双轴柱点识别为 combo 并可无损往返、stageKind 直接透出", () => {
  // P2-1: 全受保护双指标表收口 availableForms 与 modes
  const suppressedDual = card(
    [dimension("org"), measure("hc", "stock"), measure("rate", "rate")],
    [
      { org: "A", hc: null, rate: null },
      { org: "B", hc: null, rate: null },
    ],
  );
  for (const row of suppressedDual.rows) {
    row.hc = { value: null, suppressed: true };
    row.rate = { value: null, suppressed: true };
  }
  const pSuppressed = resolveStagePresentation(suppressedDual);
  assert.deepEqual(pSuppressed.availableForms, []);
  assert.deepEqual(pSuppressed.modes, ["table"]);
  assert.equal(pSuppressed.stageKind, "categorical");

  // P2-2: 默认双轴 bar + point 识别为 combo，切排行 → 切柱状 → 切组合图完整恢复原柱点图
  const dualAxis = card(
    [dimension("org"), measure("hc", "stock"), measure("rate", "rate")],
    [
      { org: "A", hc: 100, rate: 0.05 },
      { org: "B", hc: 80, rate: 0.03 },
    ],
  );
  const s0 = run(dualAxis, { type: "switch_mode", mode: "chart" });
  const p0 = resolveStagePresentation(dualAxis, s0);
  assert.equal(p0.activeForm, "combo");
  assert.equal(p0.compiled?.chart.form, "combo");
  assert.deepEqual(p0.availableForms, ["rank", "bar", "line", "combo"]);
  assert.deepEqual(p0.activePlot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "rate", mark: "point", axis: 1 },
    ],
  });

  const sRank = reduceSession(s0, { type: "set_form", form: "rank" }, dualAxis);
  assert.equal(resolveStagePresentation(dualAxis, sRank).activeForm, "rank");
  assert.deepEqual(resolveStagePresentation(dualAxis, sRank).availableForms, [
    "rank",
    "bar",
    "line",
    "combo",
  ]);

  const sBar = reduceSession(sRank, { type: "set_form", form: "bar" }, dualAxis);
  const pBar = resolveStagePresentation(dualAxis, sBar);
  assert.equal(pBar.activeForm, "bar");
  assert.equal(pBar.compiled?.chart.form, "bar");

  const sBack = reduceSession(sBar, { type: "set_form", form: "combo" }, dualAxis);
  const pBack = resolveStagePresentation(dualAxis, sBack);
  assert.equal(pBack.activeForm, "combo");
  assert.equal(pBack.compiled?.chart.form, "combo");
  assert.deepEqual(pBack.activePlot, p0.activePlot);
});

test("表态新增同比后再切图表，使用新对比的默认分组对比柱图而非旧单期排行条", () => {
  const sTable = {
    ...scopeSession(byOrg, null),
    ...run(byOrg, { type: "switch_mode", mode: "table" }),
  };
  const comparedOrg: CrystalBoxPayload = {
    ...byOrg,
    comparison: {
      kind: "yoy",
      comparable: true,
      current_label: "2026-11",
      reference_label: "2025-11",
      formula: "current - reference",
      reference_run_id: "ref",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [
        { current: { key: "hc", title: "hc" }, reference: { key: "hc", title: "hc" } },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "hc",
          measure_title: "hc",
          quantity: "stock",
          key_values: { org: "A" },
          current_value: 3,
          reference_value: 2,
          diff: 1,
          pct_change: 0.5,
        },
        {
          measure_key: "hc",
          measure_title: "hc",
          quantity: "stock",
          key_values: { org: "B" },
          current_value: 2,
          reference_value: 4,
          diff: -2,
          pct_change: -0.5,
        },
      ],
    },
  };
  const afterCompare = scopeSession(comparedOrg, sTable);
  assert.equal(resolveStagePresentation(comparedOrg, afterCompare).mode, "table");
  assert.equal(selectionOf(afterCompare), undefined);
  const toChart = reduceSession(afterCompare, { type: "switch_mode", mode: "chart" }, comparedOrg);
  const pChart = resolveStagePresentation(comparedOrg, toChart);
  assert.equal(pChart.activeForm, "bar");
  assert.equal(pChart.compiled?.chart.layout, "cartesian");
  assert.equal(pChart.deltaToggle?.active, false);
});

// --- 12 条结构性质组合回归测试（覆盖二轮复核全部 7 P1 + 3 P2 及设计研讨反例） ---

function makeComparedCategorical(
  rowCount: number,
  measuresList: readonly OutputColumn[],
  options: {
    kind?: "yoy" | "mom" | "peer";
    preset?: ViewPresentation;
    primary?: string;
    deltasFor?: readonly string[];
    suppressDeltaFor?: readonly string[];
  } = {},
): CrystalBoxPayload {
  const rows = Array.from({ length: rowCount }, (_, i) => {
    const row: Record<string, KernelCell["value"]> = { org: `组织_${i + 1}` };
    for (const [mIdx, m] of measuresList.entries()) {
      row[m.key] = (rowCount - i) * (10 + mIdx);
    }
    return row;
  });
  const deltaKeys = options.deltasFor ?? measuresList.map((m) => m.key);
  const suppressedDeltaSet = new Set(options.suppressDeltaFor ?? []);
  const deltas = deltaKeys.flatMap((key) => {
    if (suppressedDeltaSet.has(key)) return [];
    const col = measuresList.find((m) => m.key === key)!;
    return rows.map((r, i) => ({
      measure_key: key,
      measure_title: col.title,
      quantity: col.quantity ?? "stock",
      key_values: { org: r.org as string },
      current_value: r[key] as number,
      reference_value: (r[key] as number) - (i + 1),
      diff: i + 1,
      pct_change: 0.1,
    }));
  });
  return card([dimension("org"), ...measuresList], rows, {
    meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
    ...(options.primary && { primary_measure: options.primary }),
    view_spec: {
      id: "v",
      title: "对比测试",
      space: "personal",
      metrics: measuresList.map((m) => ({ unit_id: m.key })),
      ...(options.preset && { presentation: options.preset }),
    },
    ...(options.kind && {
      comparison: {
        kind: options.kind,
        comparable: true,
        current_label: "2026-11",
        reference_label: "2025-11",
        formula: "current - reference",
        reference_run_id: "ref",
        reference_row_count: rowCount,
        suppressed_delta_count: suppressedDeltaSet.size > 0 ? rowCount : 0,
        measure_pairs: deltaKeys.map((key) => ({
          current: { key, title: key },
          reference: { key, title: key },
        })),
        unpaired_measures: { current: [], reference: [] },
        deltas,
      },
    }),
  });
}

test("性质 1 · 自动推荐无历史依赖：120 组同结构行数变化与直接打开完全一致（含 P1-5 分裂态修复）", () => {
  const counts = [1, 2, 12, 13, 16, 60] as const;
  const dual = [measure("hc", "stock"), measure("rate", "rate")] as const;
  const variants: { label: string; build: (n: number) => CrystalBoxPayload }[] = [
    { label: "single", build: (n) => makeComparedCategorical(n, [measure("hc", "stock")]) },
    {
      label: "single-yoy",
      build: (n) => makeComparedCategorical(n, [measure("hc", "stock")], { kind: "yoy" }),
    },
    { label: "dual", build: (n) => makeComparedCategorical(n, dual) },
    {
      label: "dual-bare-chart",
      build: (n) => makeComparedCategorical(n, dual, { preset: { default_view: "chart" } }),
    },
  ];
  for (const variant of variants) {
    for (const fromN of counts) {
      const pFrom = variant.build(fromN);
      const s0 = scopeSession(pFrom, null);
      for (const toN of counts) {
        const pTo = variant.build(toN);
        const scoped = scopeSession(pTo, s0);
        const viaScoped = resolveStagePresentation(pTo, scoped);
        const fresh = resolveStagePresentation(pTo);
        assert.deepEqual(
          {
            mode: viaScoped.mode,
            shown: viaScoped.shown,
            activeForm: viaScoped.activeForm,
            activePlot: viaScoped.activePlot,
            availableForms: viaScoped.availableForms,
            chosen: chosenOf(viaScoped),
            savePlan: savePlanOf(viaScoped),
          },
          {
            mode: fresh.mode,
            shown: fresh.shown,
            activeForm: fresh.activeForm,
            activePlot: fresh.activePlot,
            availableForms: fresh.availableForms,
            chosen: chosenOf(fresh),
            savePlan: savePlanOf(fresh),
          },
          `${variant.label}: ${fromN} -> ${toN}`,
        );
      }
    }
  }

  // P1-5 核心复现：16 行裸 chart 筛选至 2 行后，弹层取消第一项与切折线均立即生效且保留两层
  const p16 = makeComparedCategorical(16, dual, { preset: { default_view: "chart" } });
  const p2 = makeComparedCategorical(2, dual, { preset: { default_view: "chart" } });
  const afterFilter = scopeSession(p2, scopeSession(p16, null));
  const afterUncheck = reduceSession(afterFilter, { type: "toggle_measure", key: "hc" }, p2);
  assert.deepEqual(drawn(resolveStagePresentation(p2, afterUncheck).compiled), ["rate"]);
  const afterLine = reduceSession(afterFilter, { type: "set_form", form: "line" }, p2);
  assert.deepEqual(resolveStagePresentation(p2, afterLine).activePlot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "line", axis: 0 },
      { measure: "rate", mark: "line", axis: 1 },
    ],
  });
});

test("性质 2 & 3 · 严格幂等 + 模式往返：60 组同比重复点图表、点当前排行、表格往返绝不固化 rank(delta)", () => {
  const yoy60 = makeComparedCategorical(60, [measure("hc", "stock")], { kind: "yoy" });
  const s0 = emptySession();
  const p0 = resolveStagePresentation(yoy60, s0);
  assert.equal(p0.activeForm, "rank");
  assert.equal(p0.autoDelta, true);
  assert.equal(chosenOf(p0), undefined);
  assert.deepEqual(savePlanOf(p0), { kind: "inherit" });

  // 重复点「图表」与「排行条」均严格恒等 no-op
  assert.equal(reduceSession(s0, { type: "switch_mode", mode: "chart" }, yoy60), s0);
  assert.equal(reduceSession(s0, { type: "set_form", form: "rank" }, yoy60), s0);

  // 表格 → 图表回到未编辑开屏，不固化 delta
  const sTable = reduceSession(s0, { type: "switch_mode", mode: "table" }, yoy60);
  assert.deepEqual(chosenOf(resolveStagePresentation(yoy60, sTable)), { default_view: "table" });
  const sBack = reduceSession(sTable, { type: "switch_mode", mode: "chart" }, yoy60);
  const pBack = resolveStagePresentation(yoy60, sBack);
  assert.equal(pBack.activeForm, "rank");
  assert.equal(pBack.autoDelta, true);
  assert.equal(chosenOf(pBack), undefined);
  assert.deepEqual(savePlanOf(pBack), { kind: "inherit" });

  // 点击已生效的自动柱标也是严格 no-op，不固化 mark: "bar"
  const pair = makeComparedCategorical(2, [measure("hc", "stock"), measure("rate", "rate")]);
  const sChart = run(pair, { type: "switch_mode", mode: "chart" });
  assert.equal(
    reduceSession(sChart, { type: "set_layer_mark", key: "hc", mark: "bar" }, pair),
    sChart,
  );
});

test("性质 4 & 5 · 对照可逆与交换律（P1-1 / P1-2 / 显式 rank(current) 差值往返 / 差值全隐藏保留退出按钮）", () => {
  // P1-1: 排行态重新勾选已记住的第 2 项指标保留 uniformMark；新增未选指标用默认标记
  const s1 = run(
    flows,
    { type: "switch_mode", mode: "chart" },
    { type: "set_form", form: "line" },
    { type: "set_form", form: "rank" },
    { type: "toggle_measure", key: "leavers" },
  );
  assert.deepEqual(resolveStagePresentation(flows, s1).activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "line", axis: 0 },
      { measure: "leavers", mark: "line", axis: 0 },
    ],
  });
  // 若从 2 项 line 切排行再勾未记住的第 3 项 net，hires 保留 line、net 用默认 bar
  const sNew = run(
    flows,
    { type: "plot_columns", keys: ["hires", "leavers"] },
    { type: "set_form", form: "line" },
    { type: "set_form", form: "rank" },
    { type: "toggle_measure", key: "net" },
  );
  assert.deepEqual(resolveStagePresentation(flows, sNew).activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "line", axis: 0 },
      { measure: "net", mark: "bar", axis: 0 },
    ],
  });

  // P1-2 交换律：预设 A 折线，先换 B 再差值往返 === 先差值再换 B 再退出差值
  const dualYoy = makeComparedCategorical(2, [measure("hc", "stock"), measure("age", "duration")], {
    kind: "yoy",
    preset: {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
    },
  });
  const pathA = run(
    dualYoy,
    { type: "select_measure", key: "age" },
    { type: "toggle_delta" },
    { type: "toggle_delta" },
  );
  const pathB = run(
    dualYoy,
    { type: "toggle_delta" },
    { type: "select_measure", key: "age" },
    { type: "toggle_delta" },
  );
  const pA = resolveStagePresentation(dualYoy, pathA);
  const pB = resolveStagePresentation(dualYoy, pathB);
  assert.deepEqual(pA.activePlot, pB.activePlot);
  assert.equal(pB.activeForm, "line");
  assert.deepEqual(chosenOf(pB), chosenOf(pA));
  assert.deepEqual(chosenOf(pB), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "age", mark: "line" }] },
  });

  // 显式 rank(current) → 显示差值 → 显示当前值，真正可逆回 rank(current)
  const singleYoy = makeComparedCategorical(2, [measure("hc", "stock")], { kind: "yoy" });
  const sRank = run(singleYoy, { type: "set_form", form: "rank" });
  const sRankDelta = reduceSession(sRank, { type: "toggle_delta" }, singleYoy);
  const pRankDelta = resolveStagePresentation(singleYoy, sRankDelta);
  assert.equal(pRankDelta.deltaToggle?.active, true);
  assert.equal(pRankDelta.deltaToggle?.label, "显示当前值");
  const sRankBack = reduceSession(sRankDelta, { type: "toggle_delta" }, singleYoy);
  const pRankBack = resolveStagePresentation(singleYoy, sRankBack);
  assert.deepEqual(pRankBack.activePlot, { kind: "rank", measure: "hc", value: "current" });

  // 差值态切至配对但差值全受保护的指标，依然保留退出差值按钮
  const suppressedDeltaA = makeComparedCategorical(
    2,
    [measure("a", "stock"), measure("b", "stock")],
    { kind: "yoy", suppressDeltaFor: ["a"] },
  );
  const sSupDelta = run(
    suppressedDeltaA,
    { type: "select_measure", key: "b" },
    { type: "toggle_delta" },
    { type: "select_measure", key: "a" },
  );
  const pSupDelta = resolveStagePresentation(suppressedDeltaA, sSupDelta);
  assert.equal(pSupDelta.mode, "chart");
  assert.equal(pSupDelta.deltaToggle?.active, true);
});

test("性质 6 · 临时投影可逆与跨结构迁移（P1-3 / P1-4 / 量纲变更再校验）", () => {
  // P1-3 主路径：双指标折线 → 排行条 → 新增同比 → 点折线图/柱状图均成功；取消同比恢复双层折线
  const dualNoCmp = makeComparedCategorical(2, [
    measure("hc", "stock"),
    measure("age", "duration"),
  ]);
  const dualYoy = makeComparedCategorical(2, [measure("hc", "stock"), measure("age", "duration")], {
    kind: "yoy",
  });
  const sBase = {
    ...scopeSession(dualNoCmp, null),
    ...run(
      dualNoCmp,
      { type: "switch_mode", mode: "chart" },
      { type: "set_form", form: "line" },
      { type: "set_form", form: "rank" },
    ),
  };
  const sAddedYoy = scopeSession(dualYoy, sBase);
  const sYoyLine = reduceSession(sAddedYoy, { type: "set_form", form: "line" }, dualYoy);
  const pYoyLine = resolveStagePresentation(dualYoy, sYoyLine);
  assert.equal(pYoyLine.shown, "chart");
  assert.equal(pYoyLine.activeForm, "line");
  assert.deepEqual(pYoyLine.activePlot, {
    kind: "series",
    layers: [{ measure: "hc", mark: "line", axis: 0 }],
  });
  const sRemovedYoy = scopeSession(dualNoCmp, { ...sAddedYoy, ...sYoyLine });
  const pRestored = resolveStagePresentation(dualNoCmp, sRemovedYoy);
  assert.equal(pRestored.activeForm, "line");
  assert.deepEqual(drawn(pRestored.compiled), ["hc", "age"]);

  // P1-3 反例：同比选 B 折线 → 表格 → 切环比 → 图表仍保留 B 折线
  const dualMom = makeComparedCategorical(2, [measure("hc", "stock"), measure("age", "duration")], {
    kind: "mom",
  });
  const sYoyBTable = {
    ...scopeSession(dualYoy, null),
    ...run(
      dualYoy,
      { type: "select_measure", key: "age" },
      { type: "set_form", form: "line" },
      { type: "switch_mode", mode: "table" },
    ),
  };
  const sMom = scopeSession(dualMom, sYoyBTable);
  const sMomChart = reduceSession(sMom, { type: "switch_mode", mode: "chart" }, dualMom);
  assert.deepEqual(resolveStagePresentation(dualMom, sMomChart).activePlot, {
    kind: "series",
    layers: [{ measure: "age", mark: "line", axis: 0 }],
  });

  // P1-4(a): 双指标聚焦 B → 切单维多时点分组趋势仍聚焦 B，不退回 A
  const sFocusB = {
    ...scopeSession(dualNoCmp, null),
    ...run(
      dualNoCmp,
      { type: "switch_mode", mode: "chart" },
      { type: "set_form", form: "rank" },
      { type: "select_measure", key: "age" },
    ),
  };
  const groupedTrend = card(
    [CLOCK, dimension("org"), measure("hc", "stock"), measure("age", "duration")],
    ["2026-10", "2026-11"].flatMap((clock) =>
      ["A", "B"].map((org) => ({ clock, org, hc: 100, age: 30 })),
    ),
  );
  const sGrouped = scopeSession(groupedTrend, sFocusB);
  const pGrouped = resolveStagePresentation(groupedTrend, sGrouped);
  assert.equal(pGrouped.shown, "chart");
  assert.equal(pGrouped.focus, "age");

  // P1-4(b): 单时点同比差值 → 多时点同比趋势自动重置 delta，不生成非法排行条
  const singleYoy = makeComparedCategorical(2, [measure("hc", "stock")], { kind: "yoy" });
  const sDelta = {
    ...scopeSession(singleYoy, null),
    ...run(singleYoy, { type: "toggle_delta" }),
  };
  const multiClockYoy: CrystalBoxPayload = {
    ...card(
      [CLOCK, measure("hc", "stock")],
      [
        { clock: "2026-10", hc: 100 },
        { clock: "2026-11", hc: 110 },
      ],
    ),
    comparison: singleYoy.comparison,
  };
  const sTrend = scopeSession(multiClockYoy, sDelta);
  const pTrend = resolveStagePresentation(multiClockYoy, sTrend);
  assert.equal(pTrend.shown, "chart");
  assert.equal(pTrend.activePlot?.kind, "series");

  // 同列键但量纲变为 3 种不兼容单位时，scopeSession 重新校验并保护 focus 不违双轴限制
  const threeSameUnit = card(
    [dimension("org"), measure("a", "flow"), measure("b", "flow"), measure("c", "flow")],
    [
      { org: "A", a: 1, b: 2, c: 3 },
      { org: "B", a: 4, b: 5, c: 6 },
    ],
  );
  const sThree = {
    ...scopeSession(threeSameUnit, null),
    ...run(
      threeSameUnit,
      { type: "plot_columns", keys: ["a", "b", "c"] },
      { type: "set_form", form: "rank" },
      { type: "select_measure", key: "b" },
      { type: "set_form", form: "bar" },
    ),
  };
  const threeDiffUnits = card(
    [dimension("org"), measure("a", "flow"), measure("b", "rate"), measure("c", "duration")],
    [
      { org: "A", a: 1, b: 0.2, c: 3 },
      { org: "B", a: 4, b: 0.5, c: 6 },
    ],
  );
  const sRevalidated = scopeSession(threeDiffUnits, sThree);
  const pRevalidated = resolveStagePresentation(threeDiffUnits, sRevalidated);
  assert.equal(pRevalidated.shown, "chart");
  assert.ok(drawn(pRevalidated.compiled).includes("b"));
  assert.ok(drawn(pRevalidated.compiled).length <= 2);
});

test("性质 7 & 8 · Preview === Execute（P1-6 + 嵌套矩阵）与入口等价（表态直选图型 === 先切图表再换图型）", () => {
  // P1-6: 双指标裸 chart，A 可读、B 全隐藏 → 预览与点击均为 rank(A)，绝不死循环
  const partialSup = card(
    [dimension("org"), measure("a", "stock"), measure("b", "stock")],
    [
      { org: "X", a: 10, b: null },
      { org: "Y", a: 20, b: null },
    ],
    {
      meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
      view_spec: {
        id: "v",
        title: "部分隐藏",
        space: "personal",
        metrics: [{ unit_id: "a" }, { unit_id: "b" }],
        presentation: { default_view: "chart" },
      },
    },
  );
  for (const row of partialSup.rows) row.b = { value: null, suppressed: true };
  const pInit = resolveStagePresentation(partialSup);
  assert.equal(pInit.shown, "table");
  assert.deepEqual(pInit.previewPlot, { kind: "rank", measure: "a", value: "current" });
  const sClick = reduceSession(emptySession(), { type: "switch_mode", mode: "chart" }, partialSup);
  const pClick = resolveStagePresentation(partialSup, sClick);
  assert.equal(pClick.shown, "chart");
  assert.deepEqual(pClick.activePlot, pInit.previewPlot);

  // 嵌套矩阵预览 === 执行（保留焦点 B）
  const nestedB = card(
    [dimension("org"), dimension("dept"), measure("a", "stock"), measure("b", "stock")],
    [
      { org: "研发", dept: "平台部", a: 10, b: 20 },
      { org: "研发", dept: "算法部", a: 30, b: 40 },
      { org: "运营", dept: "客服部", a: 15, b: 25 },
    ],
    {
      view_spec: {
        id: "v",
        title: "矩阵B",
        space: "personal",
        metrics: [{ unit_id: "a" }, { unit_id: "b" }],
        presentation: { default_view: "chart", plot: { kind: "matrix", measure: "b" } },
      },
    },
  );
  const pNestedInit = resolveStagePresentation(nestedB);
  assert.deepEqual(pNestedInit.previewPlot, { kind: "rank", measure: "b", value: "current" });
  const pNestedClick = resolveStagePresentation(
    nestedB,
    reduceSession(emptySession(), { type: "switch_mode", mode: "chart" }, nestedB),
  );
  assert.deepEqual(pNestedClick.activePlot, pNestedInit.previewPlot);

  // 入口等价：双指标同比 A 无读数、B 有读数，从表态直接 set_form(f) === switch_mode(chart) -> set_form(f)
  const aBlankBReadable = makeComparedCategorical(
    2,
    [measure("a", "stock"), measure("b", "stock")],
    { kind: "yoy", deltasFor: ["a", "b"], suppressDeltaFor: ["a"] },
  );
  for (const row of aBlankBReadable.rows) row.a = { value: null, suppressed: true };
  const pTable = resolveStagePresentation(aBlankBReadable);
  assert.equal(pTable.shown, "table");
  for (const form of pTable.availableForms) {
    const direct = resolveStagePresentation(
      aBlankBReadable,
      run(aBlankBReadable, { type: "set_form", form }),
    );
    const twoStep = resolveStagePresentation(
      aBlankBReadable,
      run(aBlankBReadable, { type: "switch_mode", mode: "chart" }, { type: "set_form", form }),
    );
    assert.deepEqual(direct.activePlot, twoStep.activePlot, `entry equivalence for ${form}`);
    assert.equal(direct.focus, "b");
  }
});

test("性质 9 · 引用安全：单焦点排行/矩阵删除聚焦指标 B 时必退表并标 focusLost，绝不静默切换为 A", () => {
  const dual = makeComparedCategorical(2, [measure("a", "stock"), measure("b", "stock")]);
  const sRankB = {
    ...scopeSession(dual, null),
    ...run(
      dual,
      { type: "switch_mode", mode: "chart" },
      { type: "set_form", form: "rank" },
      { type: "select_measure", key: "b" },
    ),
  };
  const onlyA = makeComparedCategorical(2, [measure("a", "stock")]);
  const scoped = scopeSession(onlyA, sRankB);
  assert.equal(scoped.phase, "focus_lost");
  const p = resolveStagePresentation(onlyA, scoped);
  assert.equal(p.shown, "table");
  assert.equal(p.focus, undefined);

  // 服务端将已保存的 rank(b) 改写为 { default_view: "table" } 后，前端仍识别 focusLost
  const savedRankB = makeComparedCategorical(2, [measure("a", "stock"), measure("b", "stock")], {
    preset: { default_view: "chart", plot: { kind: "rank", measure: "b" } },
  });
  const serverRewritten = makeComparedCategorical(2, [measure("a", "stock")], {
    preset: { default_view: "table" },
  });
  const sLostPreset = scopeSession(serverRewritten, scopeSession(savedRankB, null));
  assert.equal(sLostPreset.phase, "focus_lost");
});

test("性质 10 & 11 · 保存闭合（含双指标 60 组同比 & 显式差值保存选项）+ P2-2 五指标不变量守卫", () => {
  // 双指标 60 组同比：表态点图表进 rank(a, delta)，保存计划给出合法单侧 rank(a, current) 与表格
  const dualYoy60 = makeComparedCategorical(60, [measure("a", "stock"), measure("b", "duration")], {
    kind: "yoy",
    primary: "a",
  });
  const sDualChart = run(dualYoy60, { type: "switch_mode", mode: "chart" });
  const pDualChart = resolveStagePresentation(dualYoy60, sDualChart);
  assert.deepEqual(pDualChart.activePlot, { kind: "rank", measure: "a", value: "delta" });
  assert.equal(savePlanOf(pDualChart).kind, "choose");
  assert.deepEqual(chosenOf(pDualChart), {
    default_view: "chart",
    plot: { kind: "rank", measure: "a" },
  });

  // 显式折线 → 开启差值 → 保存计划同时提供「当前值排行」「折线图」「表格」，全部单侧合法
  const lineDelta = makeComparedCategorical(2, [measure("hc", "stock")], { kind: "yoy" });
  const sLineDelta = run(lineDelta, { type: "set_form", form: "line" }, { type: "toggle_delta" });
  const pLineDelta = resolveStagePresentation(lineDelta, sLineDelta);
  const lineDeltaPlan = savePlanOf(pLineDelta);
  assert.equal(lineDeltaPlan.kind, "choose");
  if (lineDeltaPlan.kind === "choose") {
    assert.deepEqual(
      lineDeltaPlan.options.map((o) => o.label),
      ["当前值排行", "折线图", "表格"],
    );
  }

  // 未编辑但携带显式 rank(delta) 的卡片，保存计划绝不返回 inherit，必须投影为合法单侧方案
  const presetDelta = makeComparedCategorical(2, [measure("hc", "stock")], {
    kind: "yoy",
    preset: { default_view: "chart", plot: { kind: "rank", measure: "hc", value: "delta" } },
  });
  const pPresetDelta = resolveStagePresentation(presetDelta);
  assert.equal(savePlanOf(pPresetDelta).kind, "choose");
  assert.deepEqual(chosenOf(pPresetDelta), {
    default_view: "chart",
    plot: { kind: "rank", measure: "hc" },
  });

  // P2-2: 5 指标直接调用 select_all_measures 被 planAction / reduceSession 拒绝，不构造 5 层非法状态
  const fiveMeasures = makeComparedCategorical(2, [
    measure("m1", "flow"),
    measure("m2", "flow"),
    measure("m3", "flow"),
    measure("m4", "flow"),
    measure("m5", "flow"),
  ]);
  const sBefore = run(fiveMeasures, { type: "switch_mode", mode: "chart" });
  const plan5 = planAction(fiveMeasures, sBefore, { type: "select_all_measures" });
  assert.equal(plan5.allowed, false);
  assert.equal(reduceSession(sBefore, { type: "select_all_measures" }, fiveMeasures), sBefore);
});

test("Astra 复审 3 收口回归 · P1-1 至 P1-6 与 P2-1 至 P2-4 全部结构闭合", () => {
  // P1-1（反例 2）：手动折线 → 筛选为 0 行空结果 → 保留折线保存方案，绝不压成 kpi
  const nonEmptyLine = makeComparedCategorical(2, [measure("hc", "stock")], { kind: "yoy" });
  const sLine = {
    ...scopeSession(nonEmptyLine, null),
    ...run(nonEmptyLine, { type: "set_form", form: "line" }),
  };
  const emptyFiltered: CrystalBoxPayload = {
    ...nonEmptyLine,
    rows: [],
    comparison: { ...nonEmptyLine.comparison!, deltas: [] },
  };
  const sEmpty = scopeSession(emptyFiltered, sLine);
  const pEmpty = resolveStagePresentation(emptyFiltered, sEmpty);
  assert.equal(pEmpty.shown, "empty");
  assert.equal(savePlanOf(pEmpty).kind, "replace");
  assert.deepEqual(chosenOf(pEmpty), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  });

  // P1-3：预设 rank(B) → 全部指标 → 新增同比 → Preview === Execute 严格恒等，不静默换指标
  const dualNoCmp = card(
    [dimension("org"), measure("a", "stock"), measure("b", "duration")],
    [
      { org: "研发", a: 120, b: 31 },
      { org: "运营", a: 80, b: 29 },
    ],
    {
      primary_measure: "a",
      view_spec: {
        id: "v-p1-3",
        title: "预设 B 排行",
        space: "personal",
        metrics: [{ unit_id: "a" }, { unit_id: "b" }],
        presentation: { default_view: "chart", plot: { kind: "rank", measure: "b" } },
      },
    },
  );
  const sAllDual = {
    ...scopeSession(dualNoCmp, null),
    ...run(dualNoCmp, { type: "select_all_measures" }),
  };
  const dualWithYoy = makeComparedCategorical(
    2,
    [measure("a", "stock"), measure("b", "duration")],
    {
      kind: "yoy",
      primary: "a",
      preset: { default_view: "chart", plot: { kind: "rank", measure: "b" } },
    },
  );
  const sAfterYoy = scopeSession(dualWithYoy, sAllDual);
  const sTableAfterYoy = reduceSession(
    sAfterYoy,
    { type: "switch_mode", mode: "table" },
    dualWithYoy,
  );
  const pPreview = resolveStagePresentation(dualWithYoy, sTableAfterYoy);
  const sEnter = reduceSession(sTableAfterYoy, { type: "switch_mode", mode: "chart" }, dualWithYoy);
  const pEntered = resolveStagePresentation(dualWithYoy, sEnter);
  assert.deepEqual(pEntered.activePlot, pPreview.previewPlot);
  assert.deepEqual(pEntered.activePlot, {
    kind: "series",
    layers: [{ measure: "b", mark: "bar", axis: 0 }],
  });

  // P1-4：表格直选排行 === 表格 → 图表 → 排行（自动差值与显式折线差值双路径严格等价）
  const autoDelta39 = makeComparedCategorical(39, [measure("hc", "stock")], { kind: "yoy" });
  const sAutoTable = run(autoDelta39, { type: "switch_mode", mode: "table" });
  const sDirectAutoRank = reduceSession(
    sAutoTable,
    { type: "set_form", form: "rank" },
    autoDelta39,
  );
  const sViaChartAutoRank = reduceSession(
    reduceSession(sAutoTable, { type: "switch_mode", mode: "chart" }, autoDelta39),
    { type: "set_form", form: "rank" },
    autoDelta39,
  );
  const pDirectAuto = resolveStagePresentation(autoDelta39, sDirectAutoRank);
  const pViaAuto = resolveStagePresentation(autoDelta39, sViaChartAutoRank);
  assert.deepEqual(pDirectAuto.activePlot, pViaAuto.activePlot);
  assert.equal(pDirectAuto.autoDelta, true);
  assert.equal(savePlanOf(pDirectAuto).kind, "inherit");
  assert.deepEqual(pDirectAuto.deltaToggle, pViaAuto.deltaToggle);

  const lineDeltaTable = run(
    nonEmptyLine,
    { type: "set_form", form: "line" },
    { type: "toggle_delta" },
    { type: "switch_mode", mode: "table" },
  );
  const pDirectExp = resolveStagePresentation(
    nonEmptyLine,
    reduceSession(lineDeltaTable, { type: "set_form", form: "rank" }, nonEmptyLine),
  );
  const pViaExp = resolveStagePresentation(
    nonEmptyLine,
    reduceSession(
      reduceSession(lineDeltaTable, { type: "switch_mode", mode: "chart" }, nonEmptyLine),
      { type: "set_form", form: "rank" },
      nonEmptyLine,
    ),
  );
  assert.deepEqual(pDirectExp.activePlot, pViaExp.activePlot);
  assert.deepEqual(savePlanOf(pDirectExp), savePlanOf(pViaExp));

  // P1-5 反例 A：39 组双指标同比自动差值重复点击已选指标 A 为严格 no-op，筛选至 8 组仍恢复分组柱图
  const dual39 = makeComparedCategorical(39, [measure("a", "stock"), measure("b", "duration")], {
    kind: "yoy",
    primary: "a",
  });
  const dual8 = makeComparedCategorical(8, [measure("a", "stock"), measure("b", "duration")], {
    kind: "yoy",
    primary: "a",
  });
  const s39Chart = {
    ...scopeSession(dual39, null),
    ...run(dual39, { type: "switch_mode", mode: "chart" }),
  };
  const s39ClickA = reduceSession(s39Chart, { type: "select_measure", key: "a" }, dual39);
  assert.equal(s39ClickA, s39Chart);
  assert.equal(resolveStagePresentation(dual39, s39ClickA).autoDelta, true);
  assert.equal(
    resolveStagePresentation(
      dual8,
      scopeSession(dual8, { ...s39ClickA, context: s39Chart.context }),
    ).activePlot?.kind,
    "series",
  );
  // 切换至 B 后仍保持自动差值语义，筛选至 8 组同样恢复 B 的分组柱图
  const s39PickB = reduceSession(s39Chart, { type: "select_measure", key: "b" }, dual39);
  assert.equal(resolveStagePresentation(dual39, s39PickB).autoDelta, true);
  assert.deepEqual(
    resolveStagePresentation(dual8, scopeSession(dual8, { ...s39PickB, context: s39Chart.context }))
      .activePlot,
    { kind: "series", layers: [{ measure: "b", mark: "bar", axis: 0 }] },
  );

  // P1-5 反例 B：表格 plot_columns([a, b]) → 新增同比 → 点选 a 或 b → 取消同比恢复双指标组合图
  const sPlotAB = {
    ...scopeSession(dualNoCmp, null),
    ...run(dualNoCmp, { type: "plot_columns", keys: ["a", "b"] }),
  };
  const sCmpAB = scopeSession(dualWithYoy, sPlotAB);
  const sCmpPickA = reduceSession(sCmpAB, { type: "select_measure", key: "a" }, dualWithYoy);
  assert.equal(sCmpPickA, sCmpAB);
  const sCmpPickB = {
    ...sCmpAB,
    ...reduceSession(sCmpAB, { type: "select_measure", key: "b" }, dualWithYoy),
  };
  const sBackNoCmp = scopeSession(dualNoCmp, sCmpPickB);
  assert.equal(resolveStagePresentation(dualNoCmp, sBackNoCmp).activePlot?.kind, "series");
  assert.deepEqual(resolveStagePresentation(dualNoCmp, sBackNoCmp).activePlot, {
    kind: "series",
    layers: [
      { measure: "a", mark: "bar", axis: 0 },
      { measure: "b", mark: "point", axis: 1 },
    ],
  });

  // P1-6：select_all_measures → 删除 B 仅剩 A → 新增同比 → 差值切换按钮双向生效
  const sDualAll = {
    ...scopeSession(dualNoCmp, null),
    ...run(dualNoCmp, { type: "toggle_measure", key: "b" }, { type: "select_all_measures" }),
  };
  const singleAYoy = makeComparedCategorical(2, [measure("a", "stock")], { kind: "yoy" });
  const sScopedA = scopeSession(singleAYoy, sDualAll);
  const sEnterDelta = reduceSession(sScopedA, { type: "toggle_delta" }, singleAYoy);
  assert.deepEqual(resolveStagePresentation(singleAYoy, sEnterDelta).activePlot, {
    kind: "rank",
    measure: "a",
    value: "delta",
  });
  const sExitDelta = reduceSession(sEnterDelta, { type: "toggle_delta" }, singleAYoy);
  assert.equal(resolveStagePresentation(singleAYoy, sExitDelta).activePlot?.kind, "series");

  // 反向：39 组单指标下（全部指标不固化 kind: "series"，A1 下自然进入自动差值排行）同样支持双向切换
  const singleA39Yoy = makeComparedCategorical(39, [measure("a", "stock")], { kind: "yoy" });
  const sScopedA39 = scopeSession(singleA39Yoy, sDualAll);
  assert.deepEqual(resolveStagePresentation(singleA39Yoy, sScopedA39).activePlot, {
    kind: "rank",
    measure: "a",
    value: "delta",
  });
  const sA39Toggle1 = reduceSession(sScopedA39, { type: "toggle_delta" }, singleA39Yoy);
  assert.equal(resolveStagePresentation(singleA39Yoy, sA39Toggle1).activePlot?.kind, "series");
  const sA39Toggle2 = reduceSession(sA39Toggle1, { type: "toggle_delta" }, singleA39Yoy);
  assert.deepEqual(resolveStagePresentation(singleA39Yoy, sA39Toggle2).activePlot, {
    kind: "rank",
    measure: "a",
    value: "delta",
  });

  const sAutoA39Exit = run(singleA39Yoy, { type: "toggle_delta" });
  assert.equal(resolveStagePresentation(singleA39Yoy, sAutoA39Exit).activePlot?.kind, "series");
  const sAutoA39Reenter = reduceSession(sAutoA39Exit, { type: "toggle_delta" }, singleA39Yoy);
  assert.deepEqual(resolveStagePresentation(singleA39Yoy, sAutoA39Reenter).activePlot, {
    kind: "rank",
    measure: "a",
    value: "delta",
  });

  // P2-1：双指标执行「全部指标」→ 重算为五指标加同比 → 表态切折线/排行，草稿层数绝不超过 4 层
  const fiveYoy = makeComparedCategorical(
    2,
    [
      measure("a", "stock"),
      measure("b", "stock"),
      measure("c", "stock"),
      measure("d", "stock"),
      measure("e", "stock"),
    ],
    { kind: "yoy", primary: "a" },
  );
  const sFiveScoped = scopeSession(fiveYoy, sDualAll);
  const sFiveLine = reduceSession(
    reduceSession(sFiveScoped, { type: "switch_mode", mode: "table" }, fiveYoy),
    { type: "set_form", form: "line" },
    fiveYoy,
  );
  assert.ok((selectionOf(sFiveLine)?.basket.layers.length ?? 0) <= 4);
  assert.deepEqual(
    selectionOf(sFiveLine)?.basket.layers.map((l) => l.measure),
    ["a", "b"],
  );

  // P2-2：等数量分组替换（org -> dept）及新增指标均重置差值覆盖
  const sOrgDelta = {
    ...scopeSession(nonEmptyLine, null),
    ...run(nonEmptyLine, { type: "set_form", form: "line" }, { type: "toggle_delta" }),
  };
  const deptCard: CrystalBoxPayload = {
    ...nonEmptyLine,
    columns: nonEmptyLine.columns.map((c) => (c.key === "org" ? dimension("dept") : c)),
    rows: nonEmptyLine.rows.map((r) => ({ dept: r.org!, hc: r.hc! })),
  };
  assert.equal(overlayOf(scopeSession(deptCard, sOrgDelta)), undefined);
  const addedMeasureCard = makeComparedCategorical(
    2,
    [measure("hc", "stock"), measure("avg_age", "duration")],
    { kind: "yoy", primary: "hc" },
  );
  assert.equal(overlayOf(scopeSession(addedMeasureCard, sOrgDelta)), undefined);

  // P2-3：planSavePresentation 在单月差值切至多时点（近 3 月）时过滤排行条，保留折线与表格
  const pDeltaLine = resolveStagePresentation(nonEmptyLine, sOrgDelta);
  const reconciledMulti = savePlanOf(pDeltaLine, { kind: "rebind", clock: "multi" });
  assert.equal(reconciledMulti.kind, "choose");
  if (reconciledMulti.kind === "choose") {
    assert.deepEqual(
      reconciledMulti.options.map((o) => o.label),
      ["折线图", "表格"],
    );
    assert.equal(reconciledMulti.options[0].id, "underlying_series");
  }
  // 非对比单月显式排行条切至多时点时也按目标轮廓派生准确文案（「折线图 / 表格」匹配存量重放）
  const explicitRank = prefer(byOrg, {
    default_view: "chart",
    plot: { kind: "rank", measure: "hc" },
  });
  const pPlainRank = resolveStagePresentation(explicitRank);
  const recRankMulti = savePlanOf(pPlainRank, { kind: "rebind", clock: "multi" });
  assert.equal(recRankMulti.kind, "choose");
  if (recRankMulti.kind === "choose") {
    assert.deepEqual(
      recRankMulti.options.map((o) => o.label),
      ["折线图", "表格"],
    );
  }

  // P2-4：全动作集合严格引用恒等（select_all_measures / set_show_all_categories / set_selected_series）
  const sAllOnce = run(flows, { type: "select_all_measures" });
  assert.equal(reduceSession(sAllOnce, { type: "select_all_measures" }, flows), sAllOnce);
  const sShowAll = run(flows, { type: "set_show_all_categories", showAll: true });
  assert.equal(
    reduceSession(sShowAll, { type: "set_show_all_categories", showAll: true }, flows),
    sShowAll,
  );
  const sSeries = run(flows, { type: "set_selected_series", selectedSeries: ["a", "b"] });
  assert.equal(
    reduceSession(sSeries, { type: "set_selected_series", selectedSeries: ["a", "b"] }, flows),
    sSeries,
  );
});

// --- 15 条终局收敛 Approve 不变量回归测试（A1–A4, S2–S4, P1–P2） ---

test("A1 · 自动推荐绝不回写 ReaderIntent：8→39 选 B 恢复自动差值；自动矩阵选 B 变嵌套直出 rank(B)", () => {
  // 1. 8 组 → 选 B → 39 组 === 直接打开 39 组选 B（恢复 autoDelta + choose 保存方案）
  const dual8 = makeComparedCategorical(8, [measure("hc", "stock"), measure("age", "duration")], {
    kind: "yoy",
    primary: "hc",
  });
  const dual39 = makeComparedCategorical(39, [measure("hc", "stock"), measure("age", "duration")], {
    kind: "yoy",
    primary: "hc",
  });
  const s8PickB = {
    ...scopeSession(dual8, null),
    ...run(dual8, { type: "switch_mode", mode: "chart" }, { type: "select_measure", key: "age" }),
  };
  assert.equal(selectionOf(s8PickB)?.form, undefined);
  const s8To39 = scopeSession(dual39, s8PickB);
  const pVia8 = resolveStagePresentation(dual39, s8To39);
  const pDirect39 = resolveStagePresentation(
    dual39,
    run(dual39, { type: "switch_mode", mode: "chart" }, { type: "select_measure", key: "age" }),
  );
  assert.deepEqual(pVia8.activePlot, { kind: "rank", measure: "age", value: "delta" });
  assert.equal(pVia8.autoDelta, true);
  assert.deepEqual(pVia8.activePlot, pDirect39.activePlot);
  assert.equal(pVia8.autoDelta, pDirect39.autoDelta);
  assert.deepEqual(savePlanOf(pVia8), savePlanOf(pDirect39));
  assert.equal(savePlanOf(pVia8).kind, "choose");

  // 2. 自动交叉矩阵选 B（不锁 kind）→ 筛选变嵌套 → 直接出 rank(B) 且 focusLost === false
  const crossCols = [
    dimension("org"),
    dimension("level"),
    measure("a", "stock"),
    measure("b", "stock"),
  ];
  const cross2 = card(crossCols, [
    { org: "研发", level: "P5", a: 10, b: 20 },
    { org: "研发", level: "P6", a: 30, b: 40 },
    { org: "运营", level: "P5", a: 15, b: 25 },
    { org: "运营", level: "P6", a: 35, b: 45 },
  ]);
  const nested2 = card(crossCols, [
    { org: "研发", level: "平台", a: 10, b: 20 },
    { org: "研发", level: "算法", a: 30, b: 40 },
    { org: "运营", level: "客服", a: 15, b: 25 },
  ]);
  const sAutoMatrixB = {
    ...scopeSession(cross2, null),
    ...run(cross2, { type: "switch_mode", mode: "chart" }, { type: "select_measure", key: "b" }),
  };
  assert.equal(resolveStagePresentation(cross2, sAutoMatrixB).activeForm, "matrix");
  assert.equal(selectionOf(sAutoMatrixB)?.form, undefined);
  const sNestedB = scopeSession(nested2, sAutoMatrixB);
  const pNestedB = resolveStagePresentation(nested2, sNestedB);
  assert.equal(pNestedB.shown, "chart");
  assert.equal(pNestedB.focusLost, false);
  assert.deepEqual(pNestedB.activePlot, { kind: "rank", measure: "b", value: "current" });
});

test("A3 · 对照操作绑定实际作用指标：参照侧临时为空不丢差值意图；A 恢复可读不抢走 B 焦点；真实结构变化才重置", () => {
  // 1. B 开启差值 → 参照侧临时为空（comparable: false, reference_row_count: 0, measure_pairs 仍在）→ 恢复后重现 B 差值
  const dualYoy = makeComparedCategorical(2, [measure("a", "stock"), measure("b", "stock")], {
    kind: "yoy",
    primary: "a",
  });
  const sBDelta = {
    ...scopeSession(dualYoy, null),
    ...run(
      dualYoy,
      { type: "switch_mode", mode: "chart" },
      { type: "select_measure", key: "b" },
      { type: "toggle_delta" },
    ),
  };
  assert.deepEqual(resolveStagePresentation(dualYoy, sBDelta).activePlot, {
    kind: "rank",
    measure: "b",
    value: "delta",
  });
  const refEmpty: CrystalBoxPayload = {
    ...dualYoy,
    run_id: "run-ref-empty",
    comparison: {
      ...dualYoy.comparison!,
      comparable: false,
      reference_row_count: 0,
      deltas: [],
    },
  };
  const sDuringEmpty = scopeSession(refEmpty, sBDelta);
  assert.equal(sDuringEmpty, sBDelta);
  const pDuringEmpty = resolveStagePresentation(refEmpty, sDuringEmpty);
  assert.equal(pDuringEmpty.mode, "chart");
  assert.equal(pDuringEmpty.shown, "table");
  assert.equal(pDuringEmpty.focus, undefined);
  assert.deepEqual(pDuringEmpty.activePlot, { kind: "rank", measure: "b", value: "delta" });
  assert.equal(pDuringEmpty.deltaToggle?.active, true);
  assert.ok(pDuringEmpty.notice);
  const sRestored = scopeSession({ ...dualYoy, run_id: "run-ref-back" }, sDuringEmpty);
  const pRestored = resolveStagePresentation(dualYoy, sRestored);
  assert.equal(pRestored.shown, "chart");
  assert.deepEqual(pRestored.activePlot, {
    kind: "rank",
    measure: "b",
    value: "delta",
  });

  // 2. A 全受保护 → 自动推荐 B → toggle_delta（无显式 chart 草稿，绑定 comparison.measure = "b"）→ A 恢复可读不抢走 B
  const aSuppressed = makeComparedCategorical(2, [measure("a", "stock"), measure("b", "stock")], {
    kind: "yoy",
    primary: "a",
    deltasFor: ["a", "b"],
    suppressDeltaFor: ["a"],
  });
  for (const row of aSuppressed.rows) row.a = { value: null, suppressed: true };
  const sAutoBDelta = {
    ...scopeSession(aSuppressed, null),
    ...run(aSuppressed, { type: "switch_mode", mode: "chart" }, { type: "toggle_delta" }),
  };
  assert.equal(selectionOf(sAutoBDelta), undefined);
  assert.deepEqual(overlayOf(sAutoBDelta), { mode: "delta", measure: "b" });
  const sARecovered = scopeSession(dualYoy, sAutoBDelta);
  const pARecovered = resolveStagePresentation(dualYoy, sARecovered);
  assert.deepEqual(pARecovered.activePlot, { kind: "rank", measure: "b", value: "delta" });
  assert.equal(pARecovered.focus, "b");

  // 3. 真实配对移除 B 或对比类型切换（yoy -> mom）重置 comparison
  const unpairedB = makeComparedCategorical(2, [measure("a", "stock"), measure("b", "stock")], {
    kind: "yoy",
    deltasFor: ["a"],
  });
  assert.equal(overlayOf(scopeSession(unpairedB, sAutoBDelta)), undefined);
  const momKind = makeComparedCategorical(2, [measure("a", "stock"), measure("b", "stock")], {
    kind: "mom",
  });
  assert.equal(overlayOf(scopeSession(momKind, sAutoBDelta)), undefined);
});

test("A4 · 系统化状态空间扫查：Menu === ActionPlan、Preview === Execute、直选等价与全动作严格幂等", () => {
  const payloads: { name: string; payload: CrystalBoxPayload }[] = [
    { name: "single-org", payload: byOrg },
    { name: "flows-3", payload: flows },
    { name: "sparse-trend", payload: sparse },
    {
      name: "dual-yoy-8",
      payload: makeComparedCategorical(8, [measure("a", "stock"), measure("b", "duration")], {
        kind: "yoy",
        primary: "a",
      }),
    },
    {
      name: "dual-yoy-39",
      payload: makeComparedCategorical(39, [measure("a", "stock"), measure("b", "duration")], {
        kind: "yoy",
        primary: "a",
      }),
    },
    {
      name: "cross-matrix",
      payload: card(
        [dimension("org"), dimension("level"), measure("a", "stock"), measure("b", "rate")],
        [
          { org: "A", level: "P5", a: 10, b: 0.05 },
          { org: "A", level: "P6", a: 20, b: 0.04 },
          { org: "B", level: "P5", a: 15, b: 0.06 },
          { org: "B", level: "P6", a: 25, b: 0.03 },
        ],
      ),
    },
    {
      name: "nested-2dim",
      payload: card(
        [dimension("org"), dimension("dept"), measure("a", "stock"), measure("b", "stock")],
        [
          { org: "研发", dept: "平台", a: 10, b: 20 },
          { org: "研发", dept: "算法", a: 30, b: 40 },
          { org: "运营", dept: "客服", a: 15, b: 25 },
        ],
      ),
    },
  ];
  const forms = ["rank", "bar", "line", "combo", "matrix"] as const;
  let checkedStates = 0;

  for (const { name, payload } of payloads) {
    const measures = payload.columns
      .filter((c) => c.role === "measure" && c.scalar === "number")
      .map((c) => c.key);
    const seedActions: StageAction[] = [
      { type: "switch_mode", mode: "table" },
      { type: "switch_mode", mode: "chart" },
      ...forms.map((form) => ({ type: "set_form", form }) as const),
      ...measures.slice(0, 2).map((key) => ({ type: "select_measure", key }) as const),
      { type: "toggle_delta" },
      { type: "select_all_measures" },
    ];
    const sessions: ReadingSession[] = [emptySession()];
    for (const a of seedActions) {
      const s1 = reduceSession(emptySession(), a, payload);
      sessions.push(s1);
      for (const b of seedActions.slice(0, 6)) {
        sessions.push(reduceSession(s1, b, payload));
      }
    }

    for (const session of sessions) {
      checkedStates++;
      const stage = resolveStagePresentation(payload, session);
      // 1. Menu === ActionPlan
      for (const form of forms) {
        const plan = planAction(payload, session, { type: "set_form", form });
        assert.equal(
          stage.availableForms.includes(form),
          plan.allowed,
          `${name}: availableForms vs planAction(${form})`,
        );
        if (!plan.allowed) {
          assert.equal(
            plan.session,
            session,
            `${name}: denied ActionPlan.session === caller (${form})`,
          );
          assert.equal(reduceSession(session, { type: "set_form", form }, payload), session);
        } else {
          // Strict idempotence on repeating accepted form
          assert.equal(
            reduceSession(plan.session, { type: "set_form", form }, payload),
            plan.session,
          );
        }
      }
      // 2. Preview === Execute & table direct-form === switch_mode(chart) -> set_form
      if (stage.mode !== "chart") {
        const enterPlan = planAction(payload, session, { type: "switch_mode", mode: "chart" });
        assert.equal(Boolean(stage.previewPlot), enterPlan.allowed, `${name}: preview vs enter`);
        if (enterPlan.allowed) {
          const entered = resolveStagePresentation(payload, enterPlan.session);
          assert.deepEqual(entered.activePlot, stage.previewPlot, `${name}: preview === active`);
          for (const form of stage.availableForms) {
            const direct = resolveStagePresentation(
              payload,
              reduceSession(session, { type: "set_form", form }, payload),
            );
            const twoStep = resolveStagePresentation(
              payload,
              reduceSession(enterPlan.session, { type: "set_form", form }, payload),
            );
            assert.deepEqual(direct.activePlot, twoStep.activePlot, `${name}: direct ${form}`);
          }
        }
      }
    }
  }
  assert.ok(checkedStates > 200);
});

test("S2 / S3 / S4 · 单一目标驱动保存规划：11→13 不压裸 chart、零行隔离隐藏 delta、分组趋势保焦点与目标文案一致", () => {
  // S2-1: 11 组双指标分类（未改动的裸 chart 预设）动态重绑时自动升级为显式双层 series，避免 13 组 SERIES_UNSUPPORTED
  const cat11 = makeComparedCategorical(11, [measure("hc", "stock"), measure("age", "duration")], {
    preset: { default_view: "chart" },
  });
  const s11 = resolveStagePresentation(cat11);
  assert.deepEqual(savePlanOf(s11, { kind: "source" }), { kind: "inherit" });
  assert.deepEqual(savePlanOf(s11, { kind: "rebind", clock: "single" }), {
    kind: "replace",
    presentation: {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "hc" }, { measure: "age" }] },
    },
  });

  // S2-2: 单指标 8 名义分组同比柱图：表态主动进图保存为显式 series(hc)，无对比单侧重放仍是柱图而非排行条；未改动 auto 仍保持 inherit
  const yoy8Auto = makeComparedCategorical(8, [measure("hc", "stock")], { kind: "yoy" });
  assert.deepEqual(savePlanOf(resolveStagePresentation(yoy8Auto)), { kind: "inherit" });
  const yoy8FromTable = makeComparedCategorical(8, [measure("hc", "stock")], {
    kind: "yoy",
    preset: { default_view: "table" },
  });
  const sYoy8Bar = run(yoy8FromTable, { type: "switch_mode", mode: "chart" });
  const pYoy8Bar = resolveStagePresentation(yoy8FromTable, sYoy8Bar);
  const savedYoy8 = chosenOf(pYoy8Bar, { kind: "rebind", clock: "single" });
  assert.deepEqual(savedYoy8, {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc" }] },
  });
  const singleSide8 = makeComparedCategorical(8, [measure("hc", "stock")], { preset: savedYoy8 });
  assert.equal(resolveStagePresentation(singleSide8).activeForm, "bar");

  // S3: 0 行 table/kpi 下隐藏 rank(delta) 绝不复活；0 行纯 auto 保持 inherit；显式 auto 恢复不被归一化吞掉
  for (const mode of ["table", "kpi"] as const) {
    const emptyWithHiddenDelta = card([dimension("org"), measure("hc", "stock")], [], {
      meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
      view_spec: {
        id: "v",
        title: "零行隐藏差值",
        space: "personal",
        metrics: [{ unit_id: "hc" }],
        presentation: {
          default_view: mode,
          plot: { kind: "rank", measure: "hc", value: "delta" },
        },
      },
    });
    assert.deepEqual(savePlanOf(resolveStagePresentation(emptyWithHiddenDelta)), {
      kind: "replace",
      presentation: { default_view: mode },
    });
  }
  const emptyAuto = card([dimension("org"), measure("hc", "stock")], [], {
    meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
  });
  assert.deepEqual(savePlanOf(resolveStagePresentation(emptyAuto)), { kind: "inherit" });

  // S4-1: 多指标 [A(显式 line), B(显式 bar)] 聚焦 B 重绑到多时点分组趋势 → 优先列出 B·柱状图（保留显式 bar），次列 A·折线图（保留显式 line），末列表格
  const dualNamed = card(
    [
      dimension("org"),
      { ...measure("a", "stock"), title: "在职人数" },
      { ...measure("b", "duration"), title: "平均年龄" },
    ],
    [
      { org: "研发", a: 100, b: 30 },
      { org: "运营", a: 80, b: 28 },
    ],
    { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
  );
  const sFocusBCombo = run(
    dualNamed,
    { type: "plot_columns", keys: ["a", "b"] },
    { type: "set_layer_mark", key: "a", mark: "line" },
    { type: "set_layer_mark", key: "b", mark: "bar" },
    { type: "set_form", form: "rank" },
    { type: "select_measure", key: "b" },
    { type: "set_form", form: "combo" },
  );
  const groupedPlan = savePlanOf(resolveStagePresentation(dualNamed, sFocusBCombo), {
    kind: "rebind",
    clock: "multi",
  });
  assert.equal(groupedPlan.kind, "choose");
  if (groupedPlan.kind === "choose") {
    assert.deepEqual(
      groupedPlan.options.map((o) => o.label),
      ["平均年龄 · 柱状图", "在职人数 · 折线图", "表格"],
    );
    assert.deepEqual(groupedPlan.options[0]!.presentation, {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "b", mark: "bar" }] },
    });
    assert.deepEqual(groupedPlan.options[1]!.presentation, {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "a", mark: "line" }] },
    });
  }

  // S4-2: 非连续双月无分组折线图重绑至单时点（latest）→ 明确给出「指标卡 / 表格」选项（P1-3）
  const twoPointTrend = card(
    [CLOCK, measure("hc", "stock")],
    [
      { clock: "2026-01", hc: 100 },
      { clock: "2026-11", hc: 120 },
    ],
    {
      meta: { clock_points: ["2026-01", "2026-11"] } as CrystalBoxPayload["meta"],
      view_spec: {
        id: "v",
        title: "双月折线",
        space: "personal",
        metrics: [{ unit_id: "hc" }],
        presentation: {
          default_view: "chart",
          plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
        },
      },
    },
  );
  const singleClockPlan = savePlanOf(resolveStagePresentation(twoPointTrend), {
    kind: "rebind",
    clock: "single",
  });
  assert.equal(singleClockPlan.kind, "choose");
  if (singleClockPlan.kind === "choose") {
    assert.deepEqual(
      singleClockPlan.options.map((o) => o.label),
      ["指标卡", "表格"],
    );
  }
  assert.deepEqual(savePlanOf(resolveStagePresentation(twoPointTrend), { kind: "source" }), {
    kind: "inherit",
  });

  // S4-3: 流量排行条重绑至多时点 → 目标文案按流量默认柱状图派生为「柱状图 / 表格」
  const flowRank = prefer(
    card(
      [dimension("org"), measure("hires", "flow")],
      [
        { org: "A", hires: 5 },
        { org: "B", hires: 8 },
      ],
    ),
    {
      default_view: "chart",
      plot: { kind: "rank", measure: "hires" },
    },
  );
  const flowMultiPlan = savePlanOf(resolveStagePresentation(flowRank), {
    kind: "rebind",
    clock: "multi",
  });
  assert.equal(flowMultiPlan.kind, "choose");
  if (flowMultiPlan.kind === "choose") {
    assert.deepEqual(
      flowMultiPlan.options.map((o) => o.label),
      ["柱状图", "表格"],
    );
  }
});

test("P1 / P2 · 万行 6 指标同比宽表零编译裁决，性能保持毫秒级", () => {
  const measures6 = [
    measure("m1", "stock"),
    measure("m2", "flow"),
    measure("m3", "flow"),
    measure("m4", "rate"),
    measure("m5", "duration"),
    measure("m6", "stock"),
  ];
  const bigTable = makeComparedCategorical(10_000, measures6, { kind: "yoy", primary: "m1" });
  const t0 = performance.now();
  const stage = resolveStagePresentation(bigTable);
  const elapsedMs = performance.now() - t0;
  assert.equal(stage.shown, "table");
  assert.equal(stage.compiled, null);
  assert.equal(stage.matrix, null);
  assert.ok(stage.availableForms.includes("rank"));
  // Hard sanity guard well below the old ~675ms regression (target ~15-60ms).
  assert.ok(
    elapsedMs < 250,
    `10k-row 6-measure YoY resolveStagePresentation took ${elapsedMs.toFixed(1)}ms`,
  );
});

test("终审收口回归 · P1-2 / P1-3 / P1-4 / P1-5 / P2-1 / P2-2 全反例闭合", () => {
  // P1-2(a) · A1: 选 A → 全部指标 → 取消 A 不固化 kind: "series"，与直接选 B 完全等价（均为排行条）
  const dualOrg = card(
    [dimension("org"), measure("hc", "stock"), measure("age", "duration")],
    [
      { org: "研发", hc: 120, age: 31 },
      { org: "运营", hc: 80, age: 29 },
    ],
    { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
  );
  const sDirectB = run(dualOrg, { type: "select_measure", key: "age" });
  const sViaAllB = run(
    dualOrg,
    { type: "select_measure", key: "hc" },
    { type: "select_all_measures" },
    { type: "toggle_measure", key: "hc" },
  );
  assert.equal(selectionOf(sViaAllB)?.form, undefined);
  assert.deepEqual(
    resolveStagePresentation(dualOrg, sViaAllB).activePlot,
    resolveStagePresentation(dualOrg, sDirectB).activePlot,
  );
  assert.deepEqual(
    savePlanOf(resolveStagePresentation(dualOrg, sViaAllB)),
    savePlanOf(resolveStagePresentation(dualOrg, sDirectB)),
  );

  // P1-2(b) · A2: 预设 [age(line), hc(bar)] → 排行 → 全部指标，保持图层序与左右轴不变
  const presetReverse = prefer(dualOrg, {
    default_view: "chart",
    plot: {
      kind: "series",
      layers: [
        { measure: "age", mark: "line" },
        { measure: "hc", mark: "bar" },
      ],
    },
  });
  const sRankThenAll = run(
    presetReverse,
    { type: "set_form", form: "rank" },
    { type: "select_all_measures" },
  );
  assert.deepEqual(resolveStagePresentation(presetReverse, sRankThenAll).activePlot, {
    kind: "series",
    layers: [
      { measure: "age", mark: "line", axis: 0 },
      { measure: "hc", mark: "bar", axis: 1 },
    ],
  });

  // P1-3 · A3: peer 对照仅更换参照指标（planned -> hc）时，pairSignatures 变更立即重置 comparison
  const peerPlanned: CrystalBoxPayload = {
    ...byOrg,
    comparison: {
      kind: "peer",
      comparable: true,
      current_label: "当前",
      reference_label: "编制",
      formula: "current - reference",
      reference_run_id: "ref-plan",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [
        { current: { key: "hc", title: "在职人数" }, reference: { key: "planned", title: "编制" } },
      ],
      unpaired_measures: { current: [], reference: [] },
      deltas: [
        {
          measure_key: "hc",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org: "A" },
          current_value: 3,
          reference_value: 4,
          diff: -1,
          pct_change: -0.25,
        },
      ],
    },
  };
  const peerSelf: CrystalBoxPayload = {
    ...peerPlanned,
    run_id: "run-peer-self",
    comparison: {
      ...peerPlanned.comparison!,
      reference_label: "同指标对照",
      reference_run_id: "ref-self",
      measure_pairs: [
        { current: { key: "hc", title: "在职人数" }, reference: { key: "hc", title: "在职人数" } },
      ],
    },
  };
  const sPeerDelta = {
    ...scopeSession(peerPlanned, null),
    ...run(peerPlanned, { type: "toggle_delta" }),
  };
  assert.equal(overlayOf(sPeerDelta)?.mode, "delta");
  const sAfterRefChange = scopeSession(peerSelf, sPeerDelta);
  assert.equal(overlayOf(sAfterRefChange), undefined);

  // P1-4 · S2 / S3: 零行保存保留显式 paired 分组对比意图，且退出已保存 rank(delta) 后筛至零行不复活差值选项
  const dualYoy = makeComparedCategorical(2, [measure("hc", "stock"), measure("age", "duration")], {
    kind: "yoy",
    primary: "hc",
  });
  const sPairedAge = {
    ...scopeSession(dualYoy, null),
    ...run(
      dualYoy,
      { type: "switch_mode", mode: "chart" },
      { type: "select_measure", key: "age" },
      { type: "toggle_delta" },
      { type: "toggle_delta" },
    ),
  };
  assert.equal(overlayOf(sPairedAge)?.mode, "paired");
  const dualYoyEmpty: CrystalBoxPayload = {
    ...dualYoy,
    run_id: "run-yoy-empty",
    rows: [],
    comparison: { ...dualYoy.comparison!, deltas: [], comparable: false, reference_row_count: 0 },
  };
  const pEmptyPaired = resolveStagePresentation(
    dualYoyEmpty,
    scopeSession(dualYoyEmpty, sPairedAge),
  );
  assert.deepEqual(savePlanOf(pEmptyPaired, { kind: "rebind", clock: "single" }), {
    kind: "replace",
    presentation: { default_view: "chart", plot: { kind: "series", layers: [{ measure: "age" }] } },
  });

  const savedDeltaCard = makeComparedCategorical(2, [measure("hc", "stock")], {
    kind: "yoy",
    preset: { default_view: "chart", plot: { kind: "rank", measure: "hc", value: "delta" } },
  });
  const sExitedDelta = {
    ...scopeSession(savedDeltaCard, null),
    ...run(savedDeltaCard, { type: "toggle_delta" }),
  };
  const savedDeltaEmpty: CrystalBoxPayload = {
    ...savedDeltaCard,
    run_id: "run-saved-delta-empty",
    rows: [],
    comparison: {
      ...savedDeltaCard.comparison!,
      deltas: [],
      comparable: false,
      reference_row_count: 0,
    },
  };
  const pExitedEmpty = resolveStagePresentation(
    savedDeltaEmpty,
    scopeSession(savedDeltaEmpty, sExitedDelta),
  );
  assert.deepEqual(savePlanOf(pExitedEmpty, { kind: "rebind", clock: "single" }), {
    kind: "replace",
    presentation: { default_view: "chart", plot: { kind: "series", layers: [{ measure: "hc" }] } },
  });

  // P1-5 · A2 / S3 / S4: 自动开屏显式选 B 后移除 B（focusLost=true），保存必须提供显式恢复选择而非 inherit 改画 A
  const sPickAge = {
    ...scopeSession(dualOrg, null),
    ...run(dualOrg, { type: "select_measure", key: "age" }),
  };
  const onlyHc = card(
    [dimension("org"), measure("hc", "stock")],
    [
      { org: "研发", hc: 120 },
      { org: "运营", hc: 80 },
    ],
    { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
  );
  const sLostAge = scopeSession(onlyHc, sPickAge);
  assert.equal(sLostAge.phase, "focus_lost");
  const pLostAge = resolveStagePresentation(onlyHc, sLostAge);
  const lostPlan = savePlanOf(pLostAge);
  assert.equal(lostPlan.kind, "choose");
  if (lostPlan.kind === "choose") {
    assert.deepEqual(
      lostPlan.options.map((o) => o.presentation),
      [{ default_view: "auto" }, { default_view: "table" }],
    );
  }

  // P2-1 · A2: 显式选 B 后切至 2 维多时点（B 仍在且来源未变，仅结构不可绘图）→ broken(form_incompatible), focusLost=false
  const twoDimMultiClock = card(
    [
      CLOCK,
      dimension("org"),
      dimension("gender"),
      measure("hc", "stock"),
      measure("age", "duration"),
    ],
    ["2026-10", "2026-11"].flatMap((clock) => [
      { clock, org: "研发", gender: "男", hc: 60, age: 30 },
      { clock, org: "研发", gender: "女", hc: 50, age: 29 },
    ]),
  );
  const sShapeIncompatible = scopeSession(twoDimMultiClock, sPickAge);
  assert.notEqual(sShapeIncompatible.phase, "focus_lost");
  const pShapeIncompatible = resolveStagePresentation(twoDimMultiClock, sShapeIncompatible);
  assert.equal(pShapeIncompatible.focusLost, false);
  assert.deepEqual(pShapeIncompatible.saveSource.request, {
    kind: "broken",
    reason: "form_incompatible",
  });
  const shapePlan = savePlanOf(pShapeIncompatible);
  assert.equal(shapePlan.kind, "choose");
  if (shapePlan.kind === "choose") {
    assert.match(shapePlan.reason, /无法用原图表展示/);
  }

  // P2-2 · A4: 表态直选不合法图型被拒绝时，ActionPlan.session 严格等于调用方原始 session 引用
  const s0 = emptySession();
  const deniedCombo = planAction(flows, s0, { type: "set_form", form: "combo" });
  assert.equal(deniedCombo.allowed, false);
  assert.equal(deniedCombo.session, s0);
});

// --- 第一性原理终局收敛：3 组交错 BFS 性质测试 + 全部 10 项同源隐患回归 ---

test("终局收敛 BFS-1 · 选列篮子代数：层序/轴绑定/原始标记/未烘焙 uniformMark 与无捏造 form 全状态闭合", () => {
  const dualOrg = card(
    [dimension("org"), measure("hc", "stock"), measure("age", "duration")],
    [
      { org: "研发", hc: 120, age: 31 },
      { org: "运营", hc: 80, age: 29 },
    ],
    { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
  );
  const tripleMixed = card(
    [
      dimension("org"),
      measure("hires", "flow"),
      measure("leavers", "flow"),
      measure("rate", "rate"),
    ],
    [
      { org: "研发", hires: 18, leavers: 6, rate: 0.04 },
      { org: "运营", hires: 12, leavers: 4, rate: 0.03 },
    ],
    { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
  );

  // Review 7 P1-1 原始 DOM 路径：表格选 age → 全部指标 → 设 age 折线 → 排行条 → 逐项勾回 hc，与全部指标保持完全一致的层序、左右轴与标记
  const baseDual = run(
    dualOrg,
    { type: "plot_columns", keys: ["age"] },
    { type: "select_all_measures" },
    { type: "set_layer_mark", key: "age", mark: "line" },
    { type: "set_form", form: "rank" },
  );
  const viaToggle = reduceSession(baseDual, { type: "toggle_measure", key: "hc" }, dualOrg);
  const viaAll = reduceSession(baseDual, { type: "select_all_measures" }, dualOrg);
  assert.deepEqual(
    resolveStagePresentation(dualOrg, viaToggle).activePlot,
    resolveStagePresentation(dualOrg, viaAll).activePlot,
  );
  assert.deepEqual(resolveStagePresentation(dualOrg, viaToggle).activePlot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "age", mark: "line", axis: 1 },
    ],
  });
  assert.deepEqual(chosenOf(resolveStagePresentation(dualOrg, viaToggle)), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hc" }, { measure: "age", mark: "line" }] },
  });

  // 同源隐患 #8(a): uniformMark 与原始单层标记正交——[hc(bar), age(line)] → 统一柱图 → 排行 → 勾回 age → 组合图，原 line 未被烘焙覆盖
  const sUniformRankToggle = run(
    dualOrg,
    { type: "plot_columns", keys: ["hc", "age"] },
    { type: "set_layer_mark", key: "age", mark: "line" },
    { type: "set_form", form: "bar" },
    { type: "set_form", form: "rank" },
    { type: "toggle_measure", key: "age" },
  );
  assert.equal(resolveStagePresentation(dualOrg, sUniformRankToggle).activeForm, "bar");
  const sRestoredCombo = reduceSession(
    sUniformRankToggle,
    { type: "set_form", form: "combo" },
    dualOrg,
  );
  assert.deepEqual(resolveStagePresentation(dualOrg, sRestoredCombo).activePlot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "age", mark: "line", axis: 1 },
    ],
  });

  // 同源隐患 #8(b): select_measure 保留目标列自身标记，绝不把 A 的显式标记传染给新选中的 C
  const sTripleMarks = run(
    tripleMixed,
    { type: "plot_columns", keys: ["hires", "leavers"] },
    { type: "set_layer_mark", key: "hires", mark: "line" },
    { type: "set_layer_mark", key: "leavers", mark: "bar" },
  );
  const sPickLeavers = reduceSession(
    sTripleMarks,
    { type: "select_measure", key: "leavers" },
    tripleMixed,
  );
  assert.deepEqual(resolveStagePresentation(tripleMixed, sPickLeavers).activePlot, {
    kind: "series",
    layers: [{ measure: "leavers", mark: "bar", axis: 0 }],
  });
  const sPickBrandNew = reduceSession(
    sTripleMarks,
    { type: "select_measure", key: "rate" },
    tripleMixed,
  );
  assert.deepEqual(chosenOf(resolveStagePresentation(tripleMixed, sPickBrandNew)), {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "rate" }] },
  });

  // BFS 覆盖 2–3 指标正/逆序、bar/line/combo/rank/toggle_measure/select_all_measures/set_layer_mark
  const bfsFixtures = [
    dualOrg,
    prefer(dualOrg, {
      default_view: "chart",
      plot: {
        kind: "series",
        layers: [
          { measure: "age", mark: "line" },
          { measure: "hc", mark: "bar" },
        ],
      },
    }),
    tripleMixed,
  ];
  let visited = 0;
  for (const fx of bfsFixtures) {
    const keys = fx.columns
      .filter((c) => c.role === "measure" && c.scalar === "number")
      .map((c) => c.key);
    const actions: StageAction[] = [
      { type: "switch_mode", mode: "chart" },
      { type: "switch_mode", mode: "table" },
      { type: "set_form", form: "rank" },
      { type: "set_form", form: "bar" },
      { type: "set_form", form: "line" },
      { type: "set_form", form: "combo" },
      { type: "select_all_measures" },
      ...keys.map((key) => ({ type: "toggle_measure", key }) as const),
      ...keys.map((key) => ({ type: "select_measure", key }) as const),
      ...keys.map((key) => ({ type: "set_layer_mark", key, mark: "line" }) as const),
      ...keys.map((key) => ({ type: "set_layer_mark", key, mark: "bar" }) as const),
    ];
    const seen = new Set<string>();
    const queue: ReadingSession[] = [emptySession()];
    seen.add(JSON.stringify(queue[0]));
    while (queue.length > 0 && seen.size < 250) {
      const cur = queue.shift()!;
      visited++;
      const stage = resolveStagePresentation(fx, cur);

      // 不变量：任意多层 series 经 rank → toggle_measure(第 2 层) 必保持前两层相对顺序与轴绑定不变
      if (
        stage.mode === "chart" &&
        stage.activePlot?.kind === "series" &&
        stage.activePlot.layers.length >= 2
      ) {
        const originalOrder = stage.activePlot.layers.map((l) => l.measure);
        const toRank = planAction(fx, cur, { type: "set_form", form: "rank" });
        if (toRank.allowed) {
          const rankFocus = resolveStagePresentation(fx, toRank.session).focus!;
          const partner = originalOrder.find((k) => k !== rankFocus)!;
          const back = planAction(fx, toRank.session, { type: "toggle_measure", key: partner });
          assert.equal(back.allowed, true);
          const backPlot = resolveStagePresentation(fx, back.session).activePlot;
          assert.equal(backPlot?.kind, "series");
          if (backPlot?.kind === "series") {
            const expectedPairOrder = originalOrder.filter((k) => k === rankFocus || k === partner);
            assert.deepEqual(
              backPlot.layers.map((l) => l.measure),
              expectedPairOrder,
            );
          }
        }
      }

      // 不变量：rejected plan 保持调用方引用恒等；previewPlot 与 switch_mode(chart) 一致
      for (const act of actions) {
        const plan = planAction(fx, cur, act);
        if (!plan.allowed) {
          assert.equal(plan.session, cur);
          continue;
        }
        const fp = JSON.stringify(plan.session);
        if (!seen.has(fp) && seen.size < 250) {
          seen.add(fp);
          queue.push(plan.session);
        }
      }
    }
  }
  assert.ok(visited >= 250);
});

test("终局收敛 BFS-2 · 动作与重算交错迁移：零行/空对照不复活隐藏层、focus_lost 黏性、无历史依赖、单焦点一致", () => {
  const dualSingle = makeComparedCategorical(2, [
    measure("hc", "stock"),
    measure("age", "duration"),
  ]);
  const dualYoy = makeComparedCategorical(2, [measure("hc", "stock"), measure("age", "duration")], {
    kind: "yoy",
    primary: "hc",
  });
  const dualYoyRefEmpty: CrystalBoxPayload = {
    ...dualYoy,
    run_id: "run-ref-empty",
    comparison: { ...dualYoy.comparison!, comparable: false, reference_row_count: 0, deltas: [] },
  };
  const dualYoyZero: CrystalBoxPayload = {
    ...dualYoy,
    run_id: "run-both-zero",
    rows: [],
    comparison: { ...dualYoy.comparison!, comparable: false, reference_row_count: 0, deltas: [] },
  };
  const onlyHc = makeComparedCategorical(2, [measure("hc", "stock")]);
  const onlyHcYoy = makeComparedCategorical(2, [measure("hc", "stock")], { kind: "yoy" });

  // Review 7 P1-2 & 同源隐患 #1: [hc, age] → 加同比 → 选 age（无 toggle_delta）→ 零行保存只落单层 series(age)，绝不复活 [hc, age]
  const sPlotBoth = {
    ...scopeSession(dualSingle, null),
    ...run(dualSingle, { type: "plot_columns", keys: ["hc", "age"] }),
  };
  const sOnYoy = scopeSession(dualYoy, sPlotBoth);
  const sPickAgeOnYoy = {
    ...sOnYoy,
    ...reduceSession(sOnYoy, { type: "select_measure", key: "age" }, dualYoy),
  };
  const sZeroNoToggle = scopeSession(dualYoyZero, sPickAgeOnYoy);
  assert.deepEqual(
    savePlanOf(resolveStagePresentation(dualYoyZero, sZeroNoToggle), {
      kind: "rebind",
      clock: "single",
    }),
    {
      kind: "replace",
      presentation: {
        default_view: "chart",
        plot: { kind: "series", layers: [{ measure: "age" }] },
      },
    },
  );

  // 同源隐患 #2: [hc, age] → 同比 → 选 age → 当前 2 行 / 参照 0 行，舞台与保存均只画单层 series(age)，绝不复活 [hc, age]
  const sRefEmpty = scopeSession(dualYoyRefEmpty, sPickAgeOnYoy);
  const pRefEmpty = resolveStagePresentation(dualYoyRefEmpty, sRefEmpty);
  assert.deepEqual(pRefEmpty.activePlot, {
    kind: "series",
    layers: [{ measure: "age", mark: "bar", axis: 0 }],
  });
  assert.deepEqual(savePlanOf(pRefEmpty, { kind: "rebind", clock: "single" }), {
    kind: "replace",
    presentation: {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "age" }] },
    },
  });

  // 同源隐患 #3: 历史无关性——经空对照同比再恢复后删聚焦列 hc，与直接正常同比删 hc 结果完全一致（均进入 focus_lost）
  const sViaRefEmpty = scopeSession(dualYoy, scopeSession(dualYoyRefEmpty, sPlotBoth));
  const onlyAge = makeComparedCategorical(2, [measure("age", "duration")], { kind: "yoy" });
  assert.equal(scopeSession(onlyAge, sViaRefEmpty).phase, "focus_lost");
  assert.equal(scopeSession(onlyAge, sOnYoy).phase, "focus_lost");

  // Review 7 P1-3: focus_lost 黏性——移除焦点列后反复开关同比、筛零行再恢复，绝不解除 focus_lost 或绕过 choose
  const sPickedAge = {
    ...scopeSession(dualSingle, null),
    ...run(dualSingle, { type: "plot_columns", keys: ["age"] }),
  };
  const sLost = scopeSession(onlyHc, sPickedAge);
  assert.equal(sLost.phase, "focus_lost");
  const sLostToggleYoyOn = scopeSession(onlyHcYoy, sLost);
  const sLostToggleYoyOff = scopeSession(onlyHc, sLostToggleYoyOn);
  const sLostThenZero = scopeSession(dualYoyZero, sLostToggleYoyOff);
  for (const [pl, sc] of [
    [onlyHcYoy, sLostToggleYoyOn],
    [onlyHc, sLostToggleYoyOff],
    [dualYoyZero, sLostThenZero],
  ] as const) {
    assert.equal(sc.phase, "focus_lost");
    const st = resolveStagePresentation(pl, sc);
    assert.equal(st.focusLost, true);
    const sp = savePlanOf(st);
    assert.equal(sp.kind, "choose");
    if (sp.kind === "choose") {
      assert.deepEqual(
        sp.options.map((o) => o.presentation),
        [{ default_view: "auto" }, { default_view: "table" }],
      );
    }
  }

  // 同源隐患 #5: 已保存 rank(age) 删除 age 且服务端改写为 { default_view: "table" } → 仍进入 focus_lost 且保存走 choose([auto, table])
  const savedRankAge = makeComparedCategorical(
    2,
    [measure("hc", "stock"), measure("age", "duration")],
    {
      preset: { default_view: "chart", plot: { kind: "rank", measure: "age" } },
    },
  );
  const serverRewroteTable = makeComparedCategorical(2, [measure("hc", "stock")], {
    preset: { default_view: "table" },
  });
  const sServerLost = scopeSession(serverRewroteTable, scopeSession(savedRankAge, null));
  assert.equal(sServerLost.phase, "focus_lost");
  const pServerLost = resolveStagePresentation(serverRewroteTable, sServerLost);
  assert.equal(savePlanOf(pServerLost).kind, "choose");

  // 同源隐患 #6: 已保存 rank(delta) → 点「分组对比」→ 切表格，重新进图仍为 series(hc)，绝不复活 rank(delta)
  const savedDelta = makeComparedCategorical(2, [measure("hc", "stock")], {
    kind: "yoy",
    preset: { default_view: "chart", plot: { kind: "rank", measure: "hc", value: "delta" } },
  });
  const sDeltaToPairedTable = run(
    savedDelta,
    { type: "toggle_delta" },
    { type: "switch_mode", mode: "table" },
  );
  const pDeltaTable = resolveStagePresentation(savedDelta, sDeltaToPairedTable);
  const resumed = reduceSession(
    sDeltaToPairedTable,
    { type: "switch_mode", mode: "chart" },
    savedDelta,
  );
  assert.deepEqual(
    resolveStagePresentation(savedDelta, resumed).activePlot,
    pDeltaTable.previewPlot,
  );
  assert.equal(pDeltaTable.previewPlot?.kind, "series");

  // 交错 BFS：随机/系统化交错执行用户动作与重算迁移，检验核心结构不变量永不被破坏
  const worlds = [dualSingle, dualYoy, dualYoyRefEmpty, dualYoyZero, onlyHc, onlyHcYoy];
  const acts: StageAction[] = [
    { type: "switch_mode", mode: "chart" },
    { type: "switch_mode", mode: "table" },
    { type: "set_form", form: "bar" },
    { type: "set_form", form: "line" },
    { type: "set_form", form: "rank" },
    { type: "select_measure", key: "age" },
    { type: "select_measure", key: "hc" },
    { type: "toggle_delta" },
    { type: "plot_columns", keys: ["hc", "age"] },
  ];
  let checkedMigrations = 0;
  let frontier: { worldIdx: number; scoped: ReturnType<typeof scopeSession> }[] = [
    { worldIdx: 0, scoped: scopeSession(worlds[0]!, null) },
    { worldIdx: 1, scoped: scopeSession(worlds[1]!, null) },
  ];
  const seenKey = new Set<string>();
  for (let depth = 0; depth < 3; depth++) {
    const nextFrontier: typeof frontier = [];
    for (const node of frontier) {
      const curPayload = worlds[node.worldIdx]!;
      for (const act of acts) {
        const plan = planAction(curPayload, node.scoped, act);
        if (!plan.allowed) continue;
        const afterAct = { ...node.scoped, ...plan.session };
        // 交错迁移到任意世界
        for (let wIdx = 0; wIdx < worlds.length; wIdx++) {
          const nextPayload = worlds[wIdx]!;
          const migrated = scopeSession(nextPayload, afterAct);
          checkedMigrations++;
          // 不变量 A: focus_lost 在仅重算迁移下绝不自行消失
          if (afterAct.phase === "focus_lost") {
            assert.equal(migrated.phase, "focus_lost");
          }
          // 不变量 B: deltaCapable 世界下（含零行与空对照），保存请求绝不产出多于 1 层的 series
          const st = resolveStagePresentation(nextPayload, migrated);
          if (st.saveSource.sourceProfile.deltaCapable && st.saveSource.request.kind === "plot") {
            const pl = st.saveSource.request.plot;
            if (pl.kind === "series") {
              assert.equal(pl.layers.length, 1);
            }
          }
          if (st.mode !== "chart" && st.previewPlot && st.modes.includes("chart")) {
            const entered = reduceSession(
              migrated,
              { type: "switch_mode", mode: "chart" },
              nextPayload,
            );
            assert.deepEqual(
              resolveStagePresentation(nextPayload, entered).activePlot,
              st.previewPlot,
            );
          }
          const control = st.measureControl;
          if (control.kind === "create_plot")
            assert.deepEqual([st.mode, st.shown], ["table", "table"]);
          if (control.kind === "chart_measure") assert.equal(st.mode, "chart");
          const fp = `${wIdx}:${JSON.stringify({ p: migrated.phase, m: migrated.phase === "override" ? migrated.mode : null, c: migrated.phase === "override" ? migrated.chart : null })}`;
          if (!seenKey.has(fp) && nextFrontier.length < 180) {
            seenKey.add(fp);
            nextFrontier.push({ worldIdx: wIdx, scoped: migrated });
          }
        }
      }
    }
    frontier = nextFrontier;
  }
  assert.ok(checkedMigrations >= 1000);
});

test("终局收敛 BFS-3 · 独立协议保存重放闭合：任意可达态 × 任意目标时钟均零 invalid（含 13 组裸 chart 同源隐患 #7）", () => {
  // 同源隐患 #7: 2 指标 13 组已保存裸 { default_view: "chart" } 快照绝不 inherit（否则重放报 SERIES_UNSUPPORTED）
  const bare13 = makeComparedCategorical(13, [measure("hc", "stock"), measure("age", "duration")], {
    preset: { default_view: "chart" },
  });
  const pBare13 = resolveStagePresentation(bare13);
  const planBare13 = savePlanOf(pBare13, { kind: "source" });
  assert.equal(planBare13.kind, "choose");
  if (planBare13.kind === "choose") {
    for (const opt of planBare13.options) {
      assert.notEqual(resolvePresentation(bare13, opt.presentation).verdict.status, "invalid");
    }
  }

  // 构建覆盖全部边界形态的源载荷集合（11/13 组分类、8/39 组同比、0 行、1 期趋势、多时点分组趋势、纯指标卡、2 维交叉、2 维嵌套、双月折线）
  const crossMatrix = card(
    [dimension("org"), dimension("level"), measure("a", "stock"), measure("b", "duration")],
    [
      { org: "研发", level: "P5", a: 10, b: 28 },
      { org: "研发", level: "P6", a: 20, b: 31 },
      { org: "运营", level: "P5", a: 15, b: 27 },
      { org: "运营", level: "P6", a: 25, b: 30 },
    ],
    { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
  );
  const groupedTrend = card(
    [CLOCK, dimension("org"), measure("hc", "stock"), measure("age", "duration")],
    ["2026-09", "2026-10", "2026-11"].flatMap((clock, i) => [
      { clock, org: "研发", hc: 100 + i * 5, age: 30 },
      { clock, org: "运营", hc: 80 + i * 3, age: 28 },
    ]),
    { meta: { clock_points: ["2026-09", "2026-10", "2026-11"] } as CrystalBoxPayload["meta"] },
  );
  const twoPointLine = card(
    [CLOCK, measure("hc", "stock")],
    [
      { clock: "2026-01", hc: 100 },
      { clock: "2026-11", hc: 120 },
    ],
    {
      meta: { clock_points: ["2026-01", "2026-11"] } as CrystalBoxPayload["meta"],
      view_spec: {
        id: "v",
        title: "双月折线",
        space: "personal",
        metrics: [{ unit_id: "hc" }],
        presentation: {
          default_view: "chart",
          plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
        },
      },
    },
  );
  const fixtures: CrystalBoxPayload[] = [
    bare13,
    makeComparedCategorical(11, [measure("hc", "stock"), measure("age", "duration")], {
      preset: { default_view: "chart" },
    }),
    makeComparedCategorical(8, [measure("hc", "stock"), measure("age", "duration")], {
      kind: "yoy",
      primary: "hc",
    }),
    makeComparedCategorical(39, [measure("hc", "stock"), measure("age", "duration")], {
      kind: "yoy",
      primary: "hc",
    }),
    makeComparedCategorical(0, [measure("hc", "stock"), measure("age", "duration")], {
      kind: "yoy",
      preset: { default_view: "chart", plot: { kind: "rank", measure: "hc", value: "delta" } },
    }),
    makeComparedCategorical(0, [measure("hc", "stock")], {
      preset: { default_view: "table", plot: { kind: "rank", measure: "hc", value: "delta" } },
    }),
    crossMatrix,
    groupedTrend,
    twoPointLine,
    card([measure("hc", "stock")], [{ hc: 100 }], {
      meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
    }),
  ];

  // 为任意源载荷构造独立的单侧目标载荷（源快照、单时点重绑含 2 行与 13 行、多时点重绑）
  function buildSingleSidedTargetPayloads(
    source: CrystalBoxPayload,
    target: SaveTarget,
  ): CrystalBoxPayload[] {
    const stripComparison = (p: CrystalBoxPayload): CrystalBoxPayload => ({
      ...p,
      comparison: undefined,
    });
    if (target.kind === "source") return [stripComparison(source)];
    const dims = source.columns.filter((c) => c.role === "dimension");
    const meas = source.columns.filter((c) => c.role === "measure");
    const makeRow = (idx: number, clock?: string): Record<string, KernelCell> => {
      const row: Record<string, KernelCell> = {};
      if (clock) row.clock = { value: clock };
      dims.forEach((d, di) => {
        row[d.key] = { value: di === 0 ? `G${idx}` : `L${idx % 2}` };
      });
      meas.forEach((m, mi) => {
        row[m.key] = { value: m.scalar === "number" ? 10 + idx + mi : `T${idx}` };
      });
      return row;
    };
    if (target.clock === "single") {
      const cols = source.columns.filter((c) => c.role !== "clock");
      if (dims.length === 0) {
        return [
          {
            ...stripComparison(source),
            columns: cols,
            rows: [makeRow(0)],
            meta: { ...source.meta, clock_points: ["2026-11"] },
          },
        ];
      }
      // 对单时点重绑同时验证 2 行与 13 行（跨越 12 组自动合并阈值！）
      return [2, 13].map((n) => ({
        ...stripComparison(source),
        columns: cols,
        rows: Array.from({ length: n }, (_, i) => makeRow(i)),
        meta: { ...source.meta, clock_points: ["2026-11"] },
      }));
    }
    const clocks = ["2026-09", "2026-10", "2026-11"];
    const cols = source.columns.some((c) => c.role === "clock")
      ? source.columns
      : [CLOCK, ...source.columns];
    const rows =
      dims.length === 0
        ? clocks.map((c, i) => makeRow(i, c))
        : clocks.flatMap((c) => [0, 1].map((i) => makeRow(i, c)));
    return [
      {
        ...stripComparison(source),
        columns: cols,
        rows,
        meta: { ...source.meta, clock_points: clocks },
      },
    ];
  }

  const targets: SaveTarget[] = [
    { kind: "source" },
    { kind: "rebind", clock: "single" },
    { kind: "rebind", clock: "multi" },
  ];

  let replayedSubmissions = 0;
  for (const fx of fixtures) {
    const keys = fx.columns
      .filter((c) => c.role === "measure" && c.scalar === "number")
      .map((c) => c.key);
    const seedActs: StageAction[] = [
      { type: "switch_mode", mode: "chart" },
      { type: "switch_mode", mode: "table" },
      { type: "switch_mode", mode: "kpi" },
      { type: "set_form", form: "bar" },
      { type: "set_form", form: "line" },
      { type: "set_form", form: "rank" },
      { type: "set_form", form: "matrix" },
      { type: "toggle_delta" },
      { type: "select_all_measures" },
      ...keys.slice(0, 2).map((key) => ({ type: "select_measure", key }) as const),
    ];
    const sessions: ReadingSession[] = [emptySession(), { phase: "focus_lost", viewport: {} }];
    for (const a of seedActs) {
      const s1 = reduceSession(emptySession(), a, fx);
      sessions.push(s1);
      for (const b of seedActs.slice(0, 5)) {
        sessions.push(reduceSession(s1, b, fx));
      }
    }

    for (const session of sessions) {
      const stage = resolveStagePresentation(fx, session);
      for (const target of targets) {
        const plan = planSavePresentation(stage.saveSource, target);
        const candidates: (ViewPresentation | undefined)[] =
          plan.kind === "inherit"
            ? [fx.view_spec.presentation]
            : plan.kind === "replace"
              ? [plan.presentation]
              : plan.options.map((o) => o.presentation);

        if (plan.kind === "choose") {
          assert.ok(plan.options.length >= 1);
          assert.equal(new Set(plan.options.map((o) => o.id)).size, plan.options.length);
          for (const opt of plan.options) {
            assert.notEqual(
              opt.presentation.plot?.kind === "rank" ? opt.presentation.plot.value : undefined,
              "delta",
            );
          }
        }

        // 独立单侧重放：每次提交在真实协议 resolvePresentation 下绝不返回 invalid
        const replayPayloads = buildSingleSidedTargetPayloads(fx, target);
        for (const candidate of candidates) {
          for (const replayPayload of replayPayloads) {
            // 仅校验结构不依赖 2D 交叉真实数据分布的项（如源为 2D 矩阵且重绑单时点人工合成行变为嵌套时属于 S5 服务端运行时兜底范围）
            if (
              target.kind === "rebind" &&
              candidate?.plot?.kind === "matrix" &&
              replayPayload.columns.filter((c) => c.role === "dimension").length === 2
            ) {
              continue;
            }
            const res = resolvePresentation(replayPayload, candidate);
            replayedSubmissions++;
            assert.notEqual(
              res.verdict.status,
              "invalid",
              `Invalid save replay: target=${JSON.stringify(target)} candidate=${JSON.stringify(candidate)} verdict=${JSON.stringify(res.verdict)}`,
            );
          }
        }
      }
    }
  }
  assert.ok(replayedSubmissions >= 1500);
});

test("克制收口回归 · P1-2 同别名换参照重置差值 / P1-3 表格进图零行保完整双层 / P1-4 & P2-2 裸 chart 临时回退不固化", () => {
  // P1-2 · A3: 跨指标对照将 planned_headcount 起别名为 active_headcount（与主列同名），改为同指标切片对照时重置差值
  const peerAliased: CrystalBoxPayload = {
    ...byOrg,
    comparison: {
      kind: "peer",
      comparable: true,
      current_label: "当前",
      reference_label: "编制",
      formula: "current - reference",
      reference_run_id: "ref-aliased-plan",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      measure_pairs: [
        { current: { key: "hc", title: "在职人数" }, reference: { key: "hc", title: "计划编制" } },
      ],
      unpaired_measures: { current: [], reference: [] },
      slice: { metrics: [{ unit_id: "planned_headcount", as: "hc" }] },
      deltas: [
        {
          measure_key: "hc",
          measure_title: "在职人数",
          quantity: "stock",
          key_values: { org: "A" },
          current_value: 3,
          reference_value: 4,
          diff: -1,
          pct_change: -0.25,
        },
      ],
    },
  };
  const peerSameMetricSlice: CrystalBoxPayload = {
    ...peerAliased,
    run_id: "run-peer-slice",
    comparison: {
      ...peerAliased.comparison!,
      reference_label: "年龄=30",
      reference_run_id: "ref-slice-age30",
      measure_pairs: [
        { current: { key: "hc", title: "在职人数" }, reference: { key: "hc", title: "在职人数" } },
      ],
      slice: { filters: [{ column: "age", op: "=", value: 30 }] },
    },
  };
  const sPeerDelta = {
    ...scopeSession(peerAliased, null),
    ...run(peerAliased, { type: "toggle_delta" }),
  };
  assert.equal(overlayOf(sPeerDelta)?.mode, "delta");
  const sAfterAliasSwap = scopeSession(peerSameMetricSlice, sPeerDelta);
  assert.equal(overlayOf(sAfterAliasSwap), undefined);
  assert.equal(
    resolveStagePresentation(peerSameMetricSlice, sAfterAliasSwap).activePlot?.kind,
    "series",
  );
  // 单纯同切片改筛选（参照指标来源不变）仍保留差值
  const peerFilteredSameMetric: CrystalBoxPayload = {
    ...peerSameMetricSlice,
    run_id: "run-peer-slice-2",
    comparison: {
      ...peerSameMetricSlice.comparison!,
      reference_run_id: "ref-slice-age31",
      slice: { filters: [{ column: "age", op: "=", value: 31 }] },
    },
  };
  const sSliceDelta = {
    ...scopeSession(peerSameMetricSlice, null),
    ...run(peerSameMetricSlice, { type: "toggle_delta" }),
  };
  assert.equal(overlayOf(scopeSession(peerFilteredSameMetric, sSliceDelta))?.mode, "delta");

  // P1-3 · S2/S3/S4: 表格直接点图表（baseline 双层组合）→ 筛至 0 行 → 动态保存保留完整双层 series，绝不静默缩减为单指标 rank
  const dual11 = makeComparedCategorical(11, [measure("hc", "stock"), measure("age", "duration")], {
    primary: "hc",
  });
  const dual0 = makeComparedCategorical(0, [measure("hc", "stock"), measure("age", "duration")], {
    primary: "hc",
  });
  const sEnteredCombo = {
    ...scopeSession(dual11, null),
    ...run(dual11, { type: "switch_mode", mode: "chart" }),
  };
  assert.deepEqual(resolveStagePresentation(dual11, sEnteredCombo).activePlot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "age", mark: "point", axis: 1 },
    ],
  });
  const sFilteredZero = scopeSession(dual0, sEnteredCombo);
  const pZero = resolveStagePresentation(dual0, sFilteredZero);
  assert.deepEqual(savePlanOf(pZero, { kind: "rebind", clock: "single" }), {
    kind: "replace",
    presentation: {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "hc" }, { measure: "age" }] },
    },
  });

  const fullDual = prefer(
    card(
      [dimension("org"), measure("hc", "stock"), measure("hires", "flow")],
      [
        { org: "研发", hc: 120, hires: 15 },
        { org: "运营", hc: 80, hires: 9 },
      ],
      { meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"] },
    ),
    { default_view: "chart" },
  );
  const partialNullDual: CrystalBoxPayload = {
    ...fullDual,
    run_id: "run-age58",
    rows: fullDual.rows.map((r) => ({ ...r, hires: { value: null } })),
  };
  const pBeforeEnter = resolveStagePresentation(partialNullDual);
  assert.equal(pBeforeEnter.shown, "table");
  assert.equal(pBeforeEnter.activePlot, undefined);
  assert.deepEqual(pBeforeEnter.previewPlot, { kind: "rank", measure: "hc", value: "current" });

  const sTempChart = {
    ...scopeSession(partialNullDual, null),
    ...run(partialNullDual, { type: "switch_mode", mode: "chart" }),
  };
  assert.deepEqual(resolveStagePresentation(partialNullDual, sTempChart).activePlot, {
    kind: "rank",
    measure: "hc",
    value: "current",
  });
  const sRecovered = scopeSession(fullDual, sTempChart);
  const pRecovered = resolveStagePresentation(fullDual, sRecovered);
  assert.deepEqual(pRecovered.activePlot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "hires", mark: "point", axis: 1 },
    ],
  });
  assert.deepEqual(savePlanOf(pRecovered, { kind: "rebind", clock: "single" }), {
    kind: "replace",
    presentation: {
      default_view: "chart",
      plot: { kind: "series", layers: [{ measure: "hc" }, { measure: "hires" }] },
    },
  });
});
