import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  CrystalBoxPayload,
  KernelCell,
  OutputColumn,
  PlotSpec,
  QuantityKind,
  ViewPresentation,
} from "@pa/kernel/protocol";
import {
  resolveStagePresentation,
  type StageChoices,
  scopeChoices,
} from "../src/compiler/stage_presentation.ts";

const dimension = (key: string): OutputColumn => ({
  key,
  title: key,
  role: "dimension",
  scalar: "string",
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
/** What is on stage, and the one measure it is about where it is about one. */
const staged = (payload: CrystalBoxPayload, choices?: StageChoices) => {
  const { shown, compiled, matrix } = resolveStagePresentation(payload, choices);
  const subject = compiled ? compiled.activeMeasureKey : matrix?.activeMeasure.key;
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
  const shown = (payload: CrystalBoxPayload, choices = {}) => {
    const { mode, shown } = resolveStagePresentation(payload, choices);
    return [mode, shown];
  };
  assert.deepEqual(shown(card([measure("hc")], [])), ["kpi", "empty"]);
  assert.deepEqual(shown(card([measure("hc")], [{ hc: 3 }])), ["kpi", "kpi"]);
  assert.deepEqual(shown(byOrg), ["chart", "chart"]);
  assert.deepEqual(shown(byOrg, { mode: "table" }), ["table", "table"]);
  assert.deepEqual(shown(prefer(byOrg, { default_view: "kpi" })), ["kpi", "kpi"]);
  const pivot = card(
    [dimension("org"), dimension("level"), measure("hc")],
    ["P5", "P6"].map((level) => ({ org: "A", level, hc: 3 })),
  );
  assert.deepEqual(shown(pivot), ["chart", "matrix"]);
});

test("画不出图时不提供图表，要求的图表落到表格而非指标卡", () => {
  const duplicated = { ...byOrg, rows: [...byOrg.rows, byOrg.rows[0]!] };
  for (const choices of [{}, { mode: "chart" as const }]) {
    const stage = resolveStagePresentation(prefer(duplicated, { default_view: "chart" }), choices);
    assert.deepEqual(stage.modes, ["kpi", "table"]);
    assert.deepEqual([stage.mode, stage.shown], ["table", "table"]);
    assert.equal(stage.compiled, null);
  }
});

test("所选指标画不成趋势时仍停在图表方式：选择器在，内容由表格代替", () => {
  const plot = { kind: "series" as const, layers: [{ measure: "days" }] };
  const stage = resolveStagePresentation(sparse, { plot });
  assert.ok(stage.modes.includes("chart"));
  assert.deepEqual([stage.mode, stage.shown], ["chart", "table"]);
  assert.equal(stage.compiled?.undrawable, "one_clock");
  assert.equal(stage.compiled?.measureOptions.length, 2);
  assert.deepEqual(stage.retainedPlot, plot);
});

test("自动呈现不漏列：图画不全所有指标就先给表格，单指标与同量纲趋势直接画图", () => {
  assert.deepEqual(staged(byOrg), ["chart", "hc"]);
  assert.deepEqual(staged(flows), ["table"]);
  assert.deepEqual(staged(sparse), ["table"]);

  const hires = measure("hires", "flow");
  const leavers = measure("leavers", "flow");
  const together = resolveStagePresentation(monthly([hires, leavers]));
  assert.equal(together.shown, "chart");
  assert.deepEqual(together.compiled?.drawn, ["hires", "leavers"]);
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
    { default_view: "chart", measure: "net" },
    { default_view: "auto", measure: "net" },
    { measure: "net" },
  ] satisfies ViewPresentation[]) {
    const stage = resolveStagePresentation(prefer(flows, presentation));
    assert.deepEqual([stage.shown, stage.focus, stage.focusLost], ["chart", "net", false]);
    assert.deepEqual(stage.compiled?.drawn, ["net"]);
  }
  assert.deepEqual(staged(prefer(flows, { default_view: "table", measure: "net" })), ["table"]);
});

test("读者的选择先于视图，视图先于结果自己的判断", () => {
  const net = prefer(flows, { default_view: "chart", measure: "net" });
  assert.deepEqual(staged(net), ["chart", "net"]);
  assert.deepEqual(staged(net, { mode: "table" }), ["table"]);
  assert.deepEqual(staged(net, { plot: { kind: "rank", measure: "hires" } }), ["chart", "hires"]);
  assert.deepEqual(staged(net, { mode: "chart" }), ["chart", undefined]);
  assert.deepEqual(staged(prefer(byOrg, { default_view: "table" }), { mode: "chart" }), [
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
    const stale = prefer(payload, { default_view: "chart", measure: lost });
    const stage = resolveStagePresentation(stale);
    assert.equal(stage.focusLost, true);
    assert.equal(stage.focus, undefined);
    assert.equal(stage.chosen, undefined);
    assert.equal(resolveStagePresentation(stale, { mode: "table" }).focusLost, false);
  }
  assert.deepEqual(staged(prefer(flows, { measure: "gone" })), ["table"]);
  assert.deepEqual(staged(prefer(sparse, { measure: "gone" })), ["table"]);
});

test("切到画不全的图表时点名所画的指标；画得全时不替读者点名", () => {
  assert.deepEqual(resolveStagePresentation(sparse).drawing, {
    mode: "chart",
    plot: { kind: "series", layers: [{ measure: "hc" }] },
  });
  assert.deepEqual(resolveStagePresentation(flows).drawing, { mode: "chart" });
  const { drawing } = resolveStagePresentation(sparse);
  assert.deepEqual(staged(sparse, drawing), ["chart", "hc"]);
  const led = { ...sparse, primary_measure: "days" };
  assert.deepEqual(resolveStagePresentation(led).drawing, {
    mode: "chart",
    plot: { kind: "series", layers: [{ measure: "days" }] },
  });
});

test("只有读者自己选过的呈现才会存下来，自动判断与视图原有的设置都不算", () => {
  const chosen = (payload: CrystalBoxPayload, choices?: StageChoices) =>
    resolveStagePresentation(payload, choices).chosen;
  for (const payload of [byOrg, flows, prefer(flows, { default_view: "chart", measure: "net" })]) {
    assert.equal(chosen(payload), undefined);
    assert.equal(chosen(payload, { showAllCategories: true, selectedSeries: ["A"] }), undefined);
  }
  assert.deepEqual(chosen(flows, { mode: "table" }), { default_view: "table" });
  assert.deepEqual(chosen(flows, { mode: "kpi" }), { default_view: "kpi" });
  assert.deepEqual(chosen(flows, { mode: "chart" }), { default_view: "chart" });
  assert.deepEqual(chosen(flows, { mode: "chart", plot: { kind: "rank", measure: "net" } }), {
    default_view: "chart",
    plot: { kind: "rank", measure: "net" },
  });
  const net = prefer(flows, { default_view: "chart", measure: "net" });
  assert.deepEqual(chosen(net, { plot: { kind: "rank", measure: "hires" } }), {
    default_view: "chart",
    plot: { kind: "rank", measure: "hires" },
  });
  assert.deepEqual(chosen(net, { mode: "chart" }), { default_view: "chart" });
});

test("存下的呈现重开后与保存时所见一致", () => {
  for (const payload of [byOrg, flows, sparse]) {
    const lastMeasure = payload.columns.at(-1)!.key;
    const explicitPlot: PlotSpec =
      payload === sparse
        ? { kind: "series", layers: [{ measure: lastMeasure }] }
        : { kind: "rank", measure: lastMeasure };
    for (const choices of [
      { mode: "table" },
      { mode: "kpi" },
      resolveStagePresentation(payload).drawing,
      { mode: "chart", plot: explicitPlot },
    ] satisfies StageChoices[]) {
      const seen = resolveStagePresentation(payload, choices);
      assert.deepEqual(staged(prefer(payload, seen.chosen!)), staged(payload, choices));
    }
  }
});

test("读者的选择只跟着同一结构走：结构不变时原样保留，变了只留呈现方式与仍在的指标", () => {
  const daysPlot = { kind: "series" as const, layers: [{ measure: "days" }] };
  const picked = {
    ...scopeChoices(sparse, null),
    mode: "chart" as const,
    plot: daysPlot,
    showAllCategories: true,
    selectedSeries: ["A"],
  };
  const again = { ...sparse, run_id: "run-2", rows: sparse.rows.toReversed() };
  assert.equal(scopeChoices(again, picked), picked);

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
    const { structure, ...kept } = scopeChoices(payload, picked);
    assert.notEqual(structure, picked.structure);
    assert.deepEqual(kept, { mode: "chart", plot: daysPlot });
  }
  const without = { ...sparse, columns: sparse.columns.filter((c) => c.key !== "days") };
  assert.equal(scopeChoices(without, picked).plot, undefined);
  assert.equal(scopeChoices(without, picked).focusLost, true);
});

test("空列不能作为已画全，单列与完整图的偏好在数据恢复时仍生效", () => {
  const complete = monthly([measure("hires", "flow"), measure("leavers", "flow")]);
  const sparseFlow = {
    ...complete,
    rows: complete.rows.map((row) => ({ ...row, leavers: { value: null } })),
  };
  const choice = { mode: "chart" } as const;
  const fallback = resolveStagePresentation(sparseFlow, choice);
  assert.equal(fallback.shown, "table");
  assert.equal(fallback.chartUnavailable, true);
  assert.deepEqual(fallback.chosen, { default_view: "chart" });
  assert.equal(resolveStagePresentation(prefer(sparseFlow, fallback.chosen!)).shown, "table");
  assert.deepEqual(fallback.drawing, {
    mode: "chart",
    plot: { kind: "series", layers: [{ measure: "hires" }] },
  });
  const one = resolveStagePresentation(sparseFlow, fallback.drawing);
  assert.equal(one.compiled?.together, false);
  assert.deepEqual(one.chosen, {
    default_view: "chart",
    plot: { kind: "series", layers: [{ measure: "hires" }] },
  });
  assert.deepEqual(staged(prefer(complete, fallback.chosen!)), ["chart", undefined]);
  assert.deepEqual(staged(prefer(complete, one.chosen!)), ["chart", "hires"]);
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

  const plot = {
    kind: "series" as const,
    layers: [
      { measure: "hires", mark: "bar" as const },
      { measure: "leavers", mark: "bar" as const },
      { measure: "hc", mark: "line" as const },
    ],
  };
  const chartStage = resolveStagePresentation(wide6, { mode: "chart", plot });
  assert.equal(chartStage.shown, "chart");
  assert.equal(chartStage.chartUnavailable, false);
  assert.deepEqual(chartStage.compiled?.drawn, ["hires", "leavers", "hc"]);
  assert.deepEqual(chartStage.activePlot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar", axis: 0 },
      { measure: "leavers", mark: "bar", axis: 0 },
      { measure: "hc", mark: "line", axis: 1 },
    ],
  });
  assert.deepEqual(chartStage.chosen, { default_view: "chart", plot });

  const tableStage = resolveStagePresentation(wide6, {
    mode: "table",
    plot: chartStage.retainedPlot,
  });
  assert.equal(tableStage.shown, "table");
  assert.deepEqual(tableStage.retainedPlot, plot);
  assert.deepEqual(tableStage.drawing, { mode: "chart", plot });
  assert.deepEqual(tableStage.chosen, { default_view: "table", plot });

  const restored = resolveStagePresentation(wide6, tableStage.drawing);
  assert.equal(restored.shown, "chart");
  assert.deepEqual(restored.activePlot, chartStage.activePlot);
});

test("insufficient_data 保留原 plot 声明并展表，数据恢复后自动恢复原图", () => {
  const plot = {
    kind: "series" as const,
    layers: [
      { measure: "hires", mark: "bar" as const },
      { measure: "hc", mark: "line" as const },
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
  assert.deepEqual(degraded.retainedPlot, plot);
  assert.ok(degraded.notice);

  const restored = resolveStagePresentation(recovered);
  assert.equal(restored.mode, "chart");
  assert.equal(restored.shown, "chart");
  assert.equal(restored.compiled?.undrawable, undefined);
  assert.deepEqual(restored.compiled?.drawn, ["hires", "hc"]);
});

test("scopeChoices 多层 series 部分移除时过滤保留剩余层，全失效时重置并设 focusLost", () => {
  const multi = monthly([
    measure("hires", "flow"),
    measure("leavers", "flow"),
    measure("hc", "stock"),
  ]);
  const initial = {
    ...scopeChoices(multi, null),
    mode: "chart" as const,
    plot: {
      kind: "series" as const,
      layers: [
        { measure: "hires", mark: "bar" as const },
        { measure: "leavers", mark: "bar" as const },
        { measure: "hc", mark: "line" as const },
      ],
    },
  };
  const withoutLeavers = {
    ...multi,
    columns: multi.columns.filter((c) => c.key !== "leavers"),
  };
  const partial = scopeChoices(withoutLeavers, initial);
  assert.equal(partial.focusLost, undefined);
  assert.deepEqual(partial.plot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar" },
      { measure: "hc", mark: "line" },
    ],
  });

  const onlyOther = {
    ...multi,
    columns: [CLOCK, measure("other", "flow")],
  };
  const lost = scopeChoices(onlyOther, initial);
  assert.equal(lost.plot, undefined);
  assert.equal(lost.focusLost, true);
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
  assert.ok(auto.modes.includes("chart"));
  const drawn = resolveStagePresentation(nested, auto.drawing);
  assert.equal(drawn.shown, "chart");
  assert.equal(drawn.compiled?.chart.layout, "rank");
  assert.deepEqual(
    drawn.compiled?.chart.categories.map((c) => c.label),
    ["研发 / 平台部", "运营 / 客服部", "研发 / 算法部"],
  );
});

test("scopeChoices 单时点切至多时点时平滑迁移 rank 并清除过期柱形标记，恢复自然折线趋势", () => {
  const singleClock = byOrg;
  const multiClock = card(
    [CLOCK, dimension("org"), measure("hc", "stock")],
    ["2026-09", "2026-10", "2026-11"].flatMap((clock, i) => [
      { clock, org: "A", hc: 10 + i },
      { clock, org: "B", hc: 20 + i },
    ]),
  );

  const fromSeries = {
    ...scopeChoices(singleClock, null),
    mode: "chart" as const,
    plot: { kind: "series" as const, layers: [{ measure: "hc", mark: "bar" as const }] },
  };
  const nextSeries = scopeChoices(multiClock, fromSeries);
  assert.deepEqual(nextSeries.plot, { kind: "series", layers: [{ measure: "hc" }] });
  const rendered = resolveStagePresentation(multiClock, nextSeries);
  assert.equal(rendered.shown, "chart");
  assert.equal(rendered.compiled?.chart.form, "line");

  const fromRank = {
    ...scopeChoices(singleClock, null),
    mode: "chart" as const,
    plot: { kind: "rank" as const, measure: "hc" },
  };
  const nextRank = scopeChoices(multiClock, fromRank);
  assert.deepEqual(nextRank.plot, { kind: "series", layers: [{ measure: "hc" }] });
  assert.equal(resolveStagePresentation(multiClock, nextRank).compiled?.chart.form, "line");
});

test("显式指定 mark: bar 的存量趋势图经「正常 2+ 期 → 稀疏 1 期展表 → 恢复 2+ 期」全链路保留 mark: bar", () => {
  const clocks = ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"];
  const fullTrend = card(
    [CLOCK, measure("hc", "stock")],
    clocks.map((clock, i) => ({ clock, hc: 100 + i * 5 })),
    { meta: { clock_points: clocks } as CrystalBoxPayload["meta"] },
  );
  const sparseOneClock = {
    ...fullTrend,
    run_id: "run-sparse",
    rows: [fullTrend.rows[0]!],
  };
  const recovered = { ...fullTrend, run_id: "run-recovered" };

  const explicitBar: PlotSpec = { kind: "series", layers: [{ measure: "hc", mark: "bar" }] };
  const c1 = { ...scopeChoices(fullTrend, null), mode: "chart" as const, plot: explicitBar };
  const s1 = resolveStagePresentation(fullTrend, c1);
  assert.equal(s1.shown, "chart");
  assert.equal(s1.compiled?.chart.form, "bar");

  const c2 = scopeChoices(sparseOneClock, c1);
  assert.deepEqual(c2.plot, explicitBar);
  const s2 = resolveStagePresentation(sparseOneClock, c2);
  assert.equal(s2.mode, "chart");
  assert.equal(s2.shown, "table");
  assert.equal(s2.compiled?.undrawable, "one_clock");
  assert.deepEqual(s2.retainedPlot, explicitBar);

  const c3 = scopeChoices(recovered, c2);
  assert.deepEqual(c3.plot, explicitBar);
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
  const plot: PlotSpec = { kind: "matrix", measure: "hc" };
  const stage = resolveStagePresentation(suppressedMatrix, { mode: "chart", plot });
  assert.equal(stage.mode, "chart");
  assert.equal(stage.shown, "table");
  assert.equal(stage.matrix, null);
  assert.equal(stage.compiled, null);
  assert.ok(stage.notice);
  assert.deepEqual(stage.activePlot, { kind: "matrix", measure: "hc" });
  assert.deepEqual(
    stage.capabilities.plottable_measures.map((m) => m.key),
    ["hc", "rate"],
  );
  assert.equal(stage.focus, "hc");
  assert.deepEqual(stage.retainedPlot, plot);

  const switched = resolveStagePresentation(suppressedMatrix, {
    mode: "chart",
    plot: { kind: "matrix", measure: "rate" },
  });
  assert.equal(switched.shown, "matrix");
  assert.equal(switched.matrix?.activeMeasure.key, "rate");
});

test("单行 1 维结果打开 rank 后切至 table，modes 仍保留 chart 以便切回", () => {
  const singleRowGrouped = card(
    [dimension("org"), measure("hc", "stock")],
    [{ org: "A", hc: 42 }],
    {
      meta: { clock_points: ["2026-11"] } as CrystalBoxPayload["meta"],
    },
  );
  const plot: PlotSpec = { kind: "rank", measure: "hc" };

  const inChart = resolveStagePresentation(singleRowGrouped, { mode: "chart", plot });
  assert.equal(inChart.shown, "chart");
  assert.deepEqual(inChart.modes, ["kpi", "chart", "table"]);

  const inTable = resolveStagePresentation(singleRowGrouped, {
    mode: "table",
    plot: inChart.retainedPlot,
  });
  assert.equal(inTable.shown, "table");
  assert.ok(inTable.modes.includes("chart"));
  assert.deepEqual(inTable.drawing, { mode: "chart", plot });

  const backToChart = resolveStagePresentation(singleRowGrouped, inTable.drawing);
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

  const expanded = resolveStagePresentation(sparseTop15, { showAllCategories: true });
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

  const recoveredTrend = resolveStagePresentation(nineGroups, {
    selectedSeries: ["组织1", "组织9"],
  });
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
  const explicitBar: PlotSpec = { kind: "series", layers: [{ measure: "hc", mark: "bar" }] };

  const c1 = { ...scopeChoices(full, null), mode: "chart" as const, plot: explicitBar };
  const s1 = resolveStagePresentation(full, c1);
  assert.equal(s1.shown, "chart");
  assert.equal(s1.compiled?.chart.form, "bar");

  const c2 = scopeChoices(empty, c1);
  assert.deepEqual(c2.plot, explicitBar);
  const s2 = resolveStagePresentation(empty, c2);
  assert.equal(s2.shown, "empty");
  assert.deepEqual(s2.retainedPlot, explicitBar);

  const c3 = scopeChoices(restored, c2);
  assert.deepEqual(c3.plot, explicitBar);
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
  assert.equal(stage.chosen, undefined);
});
