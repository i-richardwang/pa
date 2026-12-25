import assert from "node:assert/strict";
import { test } from "node:test";
import {
  alignComparison,
  assignAxes,
  compositeCategoryKey,
  hasUniqueCategories,
  hasUniqueTrendCoordinates,
  isCodeColumnFor,
  isMatrixCross,
  isMultiClockStructure,
  isOrderedDimension,
  MAX_MATRIX_COLUMNS,
  MAX_MULTI_MEASURES,
  MAX_VALUE_AXES,
  measureAxisCompatible,
  openingView,
  PlotSpecSchema,
  plottableMeasures,
  plotsTogether,
  PresentationInputSchema,
  presentationMeasures,
  resolvePresentation,
  samePresentation,
  selectTrendGroupKeys,
  semanticDimensions,
  unitCount,
  ViewPresentationSchema,
  type CrystalBoxPayload,
  type KernelRow,
  type OutputColumn,
  type PresentationPayload,
  type QuantityKind,
  type ViewPresentation,
} from "../src/protocol.ts";

const clockCol: OutputColumn = {
  key: "__clock_label",
  title: "观察时点",
  scalar: "string",
  role: "clock",
  suppressible: false,
};

const dim = (key: string, title: string, ordered_values?: string[]): OutputColumn => ({
  key,
  title,
  scalar: "string",
  role: "dimension",
  ...(ordered_values && { ordered_values }),
  suppressible: false,
});

const num = (
  key: string,
  title: string,
  extra: Partial<Pick<OutputColumn, "quantity" | "value_unit">> = {},
): OutputColumn => ({
  key,
  title,
  scalar: "number",
  role: "measure",
  ...extra,
  suppressible: false,
});

const textMeasure = (key: string, title: string): OutputColumn => ({
  key,
  title,
  scalar: "string",
  role: "measure",
  suppressible: false,
});

const row = (
  cells: Record<string, string | number | boolean | null | { suppressed: true }>,
): KernelRow =>
  Object.fromEntries(
    Object.entries(cells).map(([k, v]) =>
      v && typeof v === "object" && "suppressed" in v
        ? [k, { value: null, suppressed: true as const }]
        : [k, { value: v }],
    ),
  );

function makePayload(
  columns: OutputColumn[],
  rows: KernelRow[],
  extra: Partial<PresentationPayload> = {},
): PresentationPayload {
  const hasClock = columns.some((c) => c.role === "clock");
  const clockPoints = hasClock
    ? [
        ...new Set(
          rows.map((r) => r.__clock_label?.value).filter((v): v is string => typeof v === "string"),
        ),
      ]
    : ["2026-11"];
  return {
    columns,
    rows,
    meta: { clock_points: clockPoints.length ? clockPoints : ["2026-11"] },
    view_spec: {},
    ...extra,
  };
}

test("PlotSpecSchema, PresentationInputSchema and ViewPresentationSchema enforce contract boundaries", () => {
  assert.deepEqual(
    PlotSpecSchema.parse({
      kind: "series",
      layers: [
        { measure: "hires", mark: "bar" },
        { measure: "headcount", mark: "line" },
      ],
    }),
    {
      kind: "series",
      layers: [
        { measure: "hires", mark: "bar" },
        { measure: "headcount", mark: "line" },
      ],
    },
  );
  assert.deepEqual(PlotSpecSchema.parse({ kind: "rank", measure: "turnover", value: "delta" }), {
    kind: "rank",
    measure: "turnover",
    value: "delta",
  });
  assert.deepEqual(PlotSpecSchema.parse({ kind: "matrix", measure: "headcount" }), {
    kind: "matrix",
    measure: "headcount",
  });

  assert.equal(
    PlotSpecSchema.safeParse({
      kind: "series",
      layers: [{ measure: "hc" }, { measure: "hc", mark: "line" }],
    }).success,
    false,
  );
  assert.equal(
    PlotSpecSchema.safeParse({
      kind: "series",
      layers: Array.from({ length: MAX_MULTI_MEASURES + 1 }, (_, i) => ({ measure: `m_${i}` })),
    }).success,
    true,
  );
  assert.equal(
    PresentationInputSchema.safeParse({
      plot: {
        kind: "series",
        layers: Array.from({ length: MAX_MULTI_MEASURES + 1 }, (_, i) => ({ measure: `m_${i}` })),
      },
    }).success,
    true,
  );
  assert.equal(PlotSpecSchema.safeParse({ kind: "series", layers: [] }).success, false);
  assert.equal(
    PlotSpecSchema.safeParse({ kind: "rank", measure: "hc", extra: true }).success,
    false,
  );
  assert.equal(
    PlotSpecSchema.safeParse({
      kind: "series",
      layers: [{ measure: "hc", mark: "bar", color: "red" }],
    }).success,
    false,
  );
  assert.equal(PlotSpecSchema.safeParse({ kind: "matrix", measure: "BadName" }).success, false);

  assert.deepEqual(
    ViewPresentationSchema.parse({
      default_view: "table",
      measure: "hc",
      future_hint: 123,
    }),
    { default_view: "table", measure: "hc" },
  );

  assert.equal(
    PresentationInputSchema.safeParse({
      default_view: "chart",
      plot: { kind: "rank", measure: "hc" },
    }).success,
    true,
  );
  assert.equal(PresentationInputSchema.safeParse({ measure: "hc" }).success, true);
  assert.equal(
    PresentationInputSchema.safeParse({
      plot: { kind: "rank", measure: "hc" },
      measure: "hc",
    }).success,
    false,
  );
  assert.equal(
    PresentationInputSchema.safeParse({
      default_view: "chart",
      unknown_field: true,
    }).success,
    false,
  );
});

test("openingView, presentationMeasures and samePresentation handle all forms consistently", () => {
  assert.equal(openingView(), undefined);
  assert.equal(openingView({ default_view: "auto" }), undefined);
  assert.equal(openingView({ measure: "hc" }), "chart");
  assert.equal(openingView({ plot: { kind: "rank", measure: "hc" } }), "chart");
  assert.equal(
    openingView({ default_view: "auto", plot: { kind: "matrix", measure: "hc" } }),
    "chart",
  );
  assert.equal(
    openingView({ default_view: "table", plot: { kind: "rank", measure: "hc" } }),
    "table",
  );
  assert.equal(openingView({ default_view: "kpi", plot: { kind: "rank", measure: "hc" } }), "kpi");

  assert.deepEqual(presentationMeasures(), []);
  assert.deepEqual(presentationMeasures({ default_view: "table" }), []);
  assert.deepEqual(presentationMeasures({ measure: "hc" }), ["hc"]);
  assert.deepEqual(presentationMeasures({ plot: { kind: "rank", measure: "rate" } }), ["rate"]);
  assert.deepEqual(presentationMeasures({ plot: { kind: "matrix", measure: "hc" } }), ["hc"]);
  assert.deepEqual(
    presentationMeasures({
      plot: {
        kind: "series",
        layers: [{ measure: "hires" }, { measure: "exits" }, { measure: "hc" }],
      },
    }),
    ["hires", "exits", "hc"],
  );

  assert.equal(samePresentation(undefined, undefined), true);
  assert.equal(samePresentation(undefined, {}), true);
  assert.equal(samePresentation({ default_view: "auto" }, undefined), true);
  assert.equal(
    samePresentation(
      { default_view: "chart", plot: { kind: "rank", measure: "hc" } },
      { plot: { measure: "hc", kind: "rank", value: "current" }, default_view: "chart" },
    ),
    true,
  );
  assert.equal(
    samePresentation(
      { plot: { kind: "rank", measure: "hc", value: "current" } },
      { plot: { kind: "rank", measure: "hc", value: "delta" } },
    ),
    false,
  );
  assert.equal(
    samePresentation(
      { plot: { kind: "series", layers: [{ measure: "a" }, { measure: "b" }] } },
      { plot: { kind: "series", layers: [{ measure: "b" }, { measure: "a" }] } },
    ),
    false,
  );
});

test("axis compatibility, unit counting, ordered dimension and 1:1 code helpers", () => {
  const people = { symbol: "人" };
  const hires = num("hires", "入职人数", { quantity: "flow", value_unit: people });
  const exits = num("exits", "离职人数", { quantity: "flow", value_unit: people });
  const hc = num("hc", "月末在职人数", { quantity: "stock", value_unit: people });
  const unknownPeople = num("other", "其他人数", { value_unit: people });
  const rate = num("rate", "主动离职率", { quantity: "rate", value_unit: "percent" });
  const tenure = num("tenure", "司龄", { quantity: "duration", value_unit: { symbol: "年" } });

  assert.equal(unitCount([hires, exits]), 1);
  assert.deepEqual(assignAxes([hires, exits, hc]), [0, 0, 1]);
  assert.equal(unitCount([hires, exits, hc]), 2);
  assert.equal(plotsTogether([hires, exits, hc], false), true);
  assert.equal(plotsTogether([hires, exits, hc], true), false);

  assert.deepEqual(assignAxes([hires, unknownPeople, hc]), [0, 0, 1]);
  assert.equal(unitCount([hires, unknownPeople, hc]), 2);
  assert.equal(unitCount([hires, hc, rate]), 3);
  assert.equal(measureAxisCompatible([hires, hc], exits), true);
  assert.equal(measureAxisCompatible([hires, hc], rate), false);
  assert.equal(measureAxisCompatible([hires, rate], tenure), false);
  assert.equal(MAX_VALUE_AXES, 2);

  assert.deepEqual(
    plottableMeasures([clockCol, dim("org", "组织"), hires, textMeasure("note", "备注")]).map(
      (c) => c.key,
    ),
    ["hires"],
  );
  assert.equal(isOrderedDimension(dim("level", "职级", ["P5", "P6", "P7"])), true);
  assert.equal(isOrderedDimension(dim("org", "组织")), false);

  const deptId = dim("dept_id", "部门编码");
  const deptName = dim("dept_name", "部门名称");
  const deptRows = [
    row({ dept_id: "D01", dept_name: "研发部", hc: 100 }),
    row({ dept_id: "D02", dept_name: "产品部", hc: 50 }),
  ];
  assert.equal(isCodeColumnFor(deptRows, deptId, deptName), true);
  assert.equal(isCodeColumnFor(deptRows, deptName, deptId), false);
  assert.deepEqual(
    semanticDimensions([deptId, deptName, hc], deptRows).map((c) => c.key),
    ["dept_name"],
  );

  const orgDim = dim("org", "组织");
  const suppRows = [
    row({ org: { suppressed: true }, dept_name: "一部", hc: 10 }),
    row({ org: { suppressed: true }, dept_name: "一部", hc: 12 }),
  ];
  assert.notEqual(
    compositeCategoryKey(suppRows[0]!, [orgDim, deptName], 0),
    compositeCategoryKey(suppRows[1]!, [orgDim, deptName], 1),
  );
  assert.equal(hasUniqueCategories(suppRows, [orgDim, deptName]), true);
});

test("6-measure wide trend table opens as table automatically, and draws 3 explicit columns as bar+line combo", () => {
  const people = { symbol: "人" };
  const cols = [
    clockCol,
    num("hires", "入职人数", { quantity: "flow", value_unit: people }),
    num("exits", "离职人数", { quantity: "flow", value_unit: people }),
    num("hc", "月末在职人数", { quantity: "stock", value_unit: people }),
    num("vol_rate", "主动离职率", { quantity: "rate", value_unit: "percent" }),
    num("invol_rate", "被动离职率", { quantity: "rate", value_unit: "percent" }),
    num("avg_tenure", "平均司龄", { quantity: "duration", value_unit: { symbol: "年" } }),
  ];
  const rows = [
    row({
      __clock_label: "2026-09",
      hires: 12,
      exits: 5,
      hc: 500,
      vol_rate: 0.01,
      invol_rate: 0.002,
      avg_tenure: 3.1,
    }),
    row({
      __clock_label: "2026-10",
      hires: 15,
      exits: 8,
      hc: 507,
      vol_rate: 0.015,
      invol_rate: 0.003,
      avg_tenure: 3.2,
    }),
    row({
      __clock_label: "2026-11",
      hires: 10,
      exits: 6,
      hc: 511,
      vol_rate: 0.012,
      invol_rate: 0.001,
      avg_tenure: 3.2,
    }),
  ];
  const payload = makePayload(cols, rows);

  const auto = resolvePresentation(payload);
  assert.deepEqual(auto.capabilities.kinds, ["series"]);
  assert.equal(auto.capabilities.line_allowed, true);
  assert.equal(auto.capabilities.delta_allowed, false);
  assert.equal(auto.verdict.status, "ok");
  assert.equal(auto.verdict.mode, "table");
  assert.equal(auto.verdict.explicit, false);

  const combo = resolvePresentation(payload, {
    plot: {
      kind: "series",
      layers: [{ measure: "hires" }, { measure: "exits" }, { measure: "hc" }],
    },
  });
  assert.equal(combo.verdict.status, "ok");
  assert.equal(combo.verdict.mode, "chart");
  assert.equal(combo.verdict.explicit, true);
  assert.deepEqual(combo.verdict.plot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar", axis: 0 },
      { measure: "exits", mark: "bar", axis: 0 },
      { measure: "hc", mark: "line", axis: 1 },
    ],
  });
  assert.equal(combo.verdict.summary, "柱线组合图（入职人数、离职人数、月末在职人数）");

  const swapped = resolvePresentation(payload, {
    plot: {
      kind: "series",
      layers: [
        { measure: "hires", mark: "line" },
        { measure: "hc", mark: "bar" },
      ],
    },
  });
  assert.equal(swapped.verdict.status, "ok");
  assert.deepEqual(swapped.verdict.plot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "line", axis: 0 },
      { measure: "hc", mark: "bar", axis: 1 },
    ],
  });
});

test("ordered dimension allows explicit line mark, while unordered nominal dimension rejects line", () => {
  const levelDim = dim("job_level", "职级", ["P5", "P6", "P7"]);
  const orgDim = dim("org_name", "组织");
  const rateCol = num("vol_rate", "主动离职率", { quantity: "rate", value_unit: "percent" });
  const hcCol = num("hc", "在职人数", { quantity: "stock", value_unit: { symbol: "人" } });

  const orderedPayload = makePayload(
    [levelDim, hcCol, rateCol],
    [
      row({ job_level: "P5", hc: 100, vol_rate: 0.08 }),
      row({ job_level: "P6", hc: 200, vol_rate: 0.05 }),
      row({ job_level: "P7", hc: 80, vol_rate: 0.03 }),
    ],
  );
  const orderedLine = resolvePresentation(orderedPayload, {
    plot: {
      kind: "series",
      layers: [
        { measure: "hc", mark: "bar" },
        { measure: "vol_rate", mark: "line" },
      ],
    },
  });
  assert.equal(orderedLine.capabilities.line_allowed, true);
  assert.equal(orderedLine.verdict.status, "ok");
  assert.deepEqual(orderedLine.verdict.plot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "vol_rate", mark: "line", axis: 1 },
    ],
  });

  const nominalPayload = makePayload(
    [orgDim, hcCol, rateCol],
    [
      row({ org_name: "研发中心", hc: 300, vol_rate: 0.06 }),
      row({ org_name: "产品中心", hc: 120, vol_rate: 0.04 }),
    ],
  );
  const nominalLine = resolvePresentation(nominalPayload, {
    plot: {
      kind: "series",
      layers: [{ measure: "vol_rate", mark: "line" }],
    },
  });
  assert.equal(nominalLine.capabilities.line_allowed, false);
  assert.equal(nominalLine.verdict.status, "invalid");
  assert.equal(nominalLine.verdict.code, "LINE_REQUIRES_ORDER");
  assert.equal(nominalLine.verdict.disposition, "retry_with_fix");

  const nominalCombo = resolvePresentation(nominalPayload, {
    plot: {
      kind: "series",
      layers: [{ measure: "hc" }, { measure: "vol_rate" }],
    },
  });
  assert.equal(nominalCombo.verdict.status, "ok");
  assert.deepEqual(nominalCombo.verdict.plot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "vol_rate", mark: "point", axis: 1 },
    ],
  });
});

test("rejects >4 measures and >2 axes with ask_user disposition", () => {
  const people = { symbol: "人" };
  const cols = [
    clockCol,
    num("m1", "指标1", { quantity: "flow", value_unit: people }),
    num("m2", "指标2", { quantity: "flow", value_unit: people }),
    num("m3", "指标3", { quantity: "flow", value_unit: people }),
    num("m4", "指标4", { quantity: "flow", value_unit: people }),
    num("m5", "指标5", { quantity: "flow", value_unit: people }),
    num("hc", "在职人数", { quantity: "stock", value_unit: people }),
    num("rate", "离职率", { quantity: "rate", value_unit: "percent" }),
  ];
  const rows = [
    row({ __clock_label: "2026-10", m1: 1, m2: 2, m3: 3, m4: 4, m5: 5, hc: 100, rate: 0.05 }),
    row({ __clock_label: "2026-11", m1: 2, m2: 3, m3: 4, m4: 5, m5: 6, hc: 105, rate: 0.04 }),
  ];
  const payload = makePayload(cols, rows);

  const tooMany = resolvePresentation(payload, {
    plot: {
      kind: "series",
      layers: [
        { measure: "m1" },
        { measure: "m2" },
        { measure: "m3" },
        { measure: "m4" },
        { measure: "m5" },
      ],
    },
  });
  assert.equal(tooMany.verdict.status, "invalid");
  assert.equal(tooMany.verdict.code, "TOO_MANY_MEASURES");
  assert.equal(tooMany.verdict.disposition, "ask_user");

  const tooManyAxes = resolvePresentation(payload, {
    plot: {
      kind: "series",
      layers: [{ measure: "m1" }, { measure: "hc" }, { measure: "rate" }],
    },
  });
  assert.equal(tooManyAxes.verdict.status, "invalid");
  assert.equal(tooManyAxes.verdict.code, "TOO_MANY_AXES");
  assert.equal(tooManyAxes.verdict.disposition, "ask_user");
});

test("nested 2D allows series/rank and rejects matrix; non-nested 2D allows matrix/series/rank", () => {
  const orgDim = dim("organization_name", "组织");
  const deptDim = dim("department_name", "部门");
  const levelDim = dim("job_level", "职级", ["P5", "P6"]);
  const hcCol = num("hc", "在职人数", { quantity: "stock", value_unit: { symbol: "人" } });
  const planCol = num("plan", "编制人数", { quantity: "stock", value_unit: { symbol: "人" } });

  const nestedRows = [
    row({ organization_name: "研发中心", department_name: "前端组", hc: 40, plan: 45 }),
    row({ organization_name: "研发中心", department_name: "后端组", hc: 60, plan: 60 }),
    row({ organization_name: "产品中心", department_name: "设计组", hc: 20, plan: 25 }),
  ];
  assert.equal(isMatrixCross(nestedRows, orgDim, deptDim), false);
  const nestedPayload = makePayload([orgDim, deptDim, hcCol, planCol], nestedRows);

  const nestedAuto = resolvePresentation(nestedPayload);
  assert.deepEqual(nestedAuto.capabilities.kinds, ["series", "rank"]);
  assert.equal(nestedAuto.verdict.status, "ok");
  assert.equal(nestedAuto.verdict.mode, "table");

  const nestedRank = resolvePresentation(nestedPayload, {
    plot: { kind: "rank", measure: "hc" },
  });
  assert.equal(nestedRank.verdict.status, "ok");
  assert.deepEqual(nestedRank.verdict.plot, { kind: "rank", measure: "hc", value: "current" });

  const nestedSeries = resolvePresentation(nestedPayload, {
    plot: { kind: "series", layers: [{ measure: "hc" }, { measure: "plan" }] },
  });
  assert.equal(nestedSeries.verdict.status, "ok");
  assert.deepEqual(nestedSeries.verdict.plot, {
    kind: "series",
    layers: [
      { measure: "hc", mark: "bar", axis: 0 },
      { measure: "plan", mark: "bar", axis: 0 },
    ],
  });

  const nestedMatrix = resolvePresentation(nestedPayload, {
    plot: { kind: "matrix", measure: "hc" },
  });
  assert.equal(nestedMatrix.verdict.status, "invalid");
  assert.equal(nestedMatrix.verdict.code, "MATRIX_UNSUPPORTED");
  assert.equal(nestedMatrix.verdict.disposition, "retry_with_fix");

  const crossRows = [
    row({ organization_name: "研发中心", job_level: "P5", hc: 40 }),
    row({ organization_name: "研发中心", job_level: "P6", hc: 60 }),
    row({ organization_name: "产品中心", job_level: "P5", hc: 20 }),
    row({ organization_name: "产品中心", job_level: "P6", hc: 30 }),
  ];
  assert.equal(isMatrixCross(crossRows, orgDim, levelDim), true);
  const crossPayload = makePayload([orgDim, levelDim, hcCol], crossRows);

  const crossAuto = resolvePresentation(crossPayload);
  assert.deepEqual(crossAuto.capabilities.kinds, ["series", "rank", "matrix"]);
  assert.equal(crossAuto.verdict.status, "ok");
  assert.equal(crossAuto.verdict.mode, "chart");
  assert.deepEqual(crossAuto.verdict.plot, { kind: "matrix", measure: "hc" });
  assert.equal(crossAuto.verdict.summary, "透视矩阵（在职人数）");

  assert.equal(
    resolvePresentation(crossPayload, { plot: { kind: "rank", measure: "hc" } }).verdict.status,
    "ok",
  );
  assert.equal(
    resolvePresentation(crossPayload, {
      plot: { kind: "series", layers: [{ measure: "hc" }] },
    }).verdict.status,
    "ok",
  );

  const wideCrossRows = Array.from({ length: MAX_MATRIX_COLUMNS + 1 }, (_, i) =>
    row({ organization_name: "研发中心", job_level: `L${i}`, hc: i + 1 }),
  );
  assert.equal(isMatrixCross(wideCrossRows, orgDim, levelDim), false);
});

test("rank and rank(delta) validation and comparison single-measure constraint", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock", value_unit: { symbol: "人" } });
  const rateCol = num("vol_rate", "主动离职率", { quantity: "rate", value_unit: "percent" });
  const rows = [
    row({ org_name: "研发中心", hc: 300, vol_rate: 0.06 }),
    row({ org_name: "产品中心", hc: 120, vol_rate: 0.04 }),
  ];

  const plainPayload = makePayload([orgDim, hcCol, rateCol], rows);
  const noDelta = resolvePresentation(plainPayload, {
    plot: { kind: "rank", measure: "vol_rate", value: "delta" },
  });
  assert.equal(noDelta.capabilities.delta_allowed, false);
  assert.equal(noDelta.verdict.status, "invalid");
  assert.equal(noDelta.verdict.code, "DELTA_UNAVAILABLE");
  assert.equal(noDelta.verdict.disposition, "retry_with_fix");

  const comparedPayload = makePayload([orgDim, hcCol, rateCol], rows, {
    comparison: {
      comparable: true,
      measure_pairs: [
        {
          current: { key: "vol_rate", title: "主动离职率" },
          reference: { key: "vol_rate", title: "主动离职率" },
        },
      ],
      deltas: [{ measure_key: "vol_rate" }],
    },
  });
  const okDelta = resolvePresentation(comparedPayload, {
    plot: { kind: "rank", measure: "vol_rate", value: "delta" },
  });
  assert.equal(okDelta.capabilities.delta_allowed, true);
  assert.equal(okDelta.verdict.status, "ok");
  assert.deepEqual(okDelta.verdict.plot, { kind: "rank", measure: "vol_rate", value: "delta" });
  assert.equal(okDelta.verdict.summary, "排行条（主动离职率 · 差值）");

  const unpairedDelta = resolvePresentation(comparedPayload, {
    plot: { kind: "rank", measure: "hc", value: "delta" },
  });
  assert.equal(unpairedDelta.verdict.status, "invalid");
  assert.equal(unpairedDelta.verdict.code, "DELTA_UNAVAILABLE");

  const multiCompared = resolvePresentation(comparedPayload, {
    plot: { kind: "series", layers: [{ measure: "hc" }, { measure: "vol_rate" }] },
  });
  assert.equal(multiCompared.verdict.status, "invalid");
  assert.equal(multiCompared.verdict.code, "COMPARISON_SINGLE_MEASURE");
  assert.equal(multiCompared.verdict.disposition, "ask_user");

  const groupedTrendPayload = makePayload(
    [clockCol, orgDim, hcCol, rateCol],
    [
      row({ __clock_label: "2026-10", org_name: "研发中心", hc: 300, vol_rate: 0.06 }),
      row({ __clock_label: "2026-11", org_name: "研发中心", hc: 310, vol_rate: 0.05 }),
    ],
  );
  const groupedMulti = resolvePresentation(groupedTrendPayload, {
    plot: { kind: "series", layers: [{ measure: "hc" }, { measure: "vol_rate" }] },
  });
  assert.equal(groupedMulti.verdict.status, "invalid");
  assert.equal(groupedMulti.verdict.code, "GROUPED_TREND_SINGLE_MEASURE");
  assert.equal(groupedMulti.verdict.disposition, "ask_user");
});

test("valid presentation with insufficient runtime data returns insufficient_data and preserves requested", () => {
  const hcCol = num("hc", "在职人数", { quantity: "stock", value_unit: { symbol: "人" } });
  const orgDim = dim("org_name", "组织");

  const emptyTrend = makePayload([clockCol, hcCol], [], {
    meta: { clock_points: ["2026-10", "2026-11"] },
  });
  const reqTrend: ViewPresentation = {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  };
  const rEmpty = resolvePresentation(emptyTrend, reqTrend);
  assert.equal(rEmpty.verdict.status, "insufficient_data");
  assert.equal(rEmpty.verdict.reason, "empty");
  assert.equal(rEmpty.verdict.fallback, "empty");
  assert.deepEqual(rEmpty.verdict.requested, reqTrend);

  const oneClockTrend = makePayload(
    [clockCol, hcCol],
    [
      row({ __clock_label: "2026-10", hc: { suppressed: true } }),
      row({ __clock_label: "2026-11", hc: 120 }),
    ],
    { meta: { clock_points: ["2026-10", "2026-11"] } },
  );
  const rOneClock = resolvePresentation(oneClockTrend, reqTrend);
  assert.equal(rOneClock.verdict.status, "insufficient_data");
  assert.equal(rOneClock.verdict.reason, "one_clock");
  assert.equal(rOneClock.verdict.fallback, "table");
  assert.deepEqual(rOneClock.verdict.requested, reqTrend);

  const suppressedRank = makePayload(
    [orgDim, hcCol],
    [
      row({ org_name: "研发中心", hc: { suppressed: true } }),
      row({ org_name: "产品中心", hc: { suppressed: true } }),
    ],
  );
  const reqRank: ViewPresentation = { plot: { kind: "rank", measure: "hc" } };
  const rSuppressed = resolvePresentation(suppressedRank, reqRank);
  assert.equal(rSuppressed.verdict.status, "insufficient_data");
  assert.equal(rSuppressed.verdict.reason, "no_readings");
  assert.equal(rSuppressed.verdict.fallback, "table");
  assert.deepEqual(rSuppressed.verdict.requested, reqRank);
});

test("unknown derived column like hc__delta returns MEASURE_UNKNOWN with plottable_measures hint", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const noteCol = textMeasure("note", "备注");
  const payload = makePayload(
    [orgDim, hcCol, noteCol],
    [
      row({ org_name: "研发中心", hc: 300, note: "正常" }),
      row({ org_name: "产品中心", hc: 120, note: "正常" }),
    ],
  );

  const derivedCol = resolvePresentation(payload, {
    plot: { kind: "rank", measure: "hc__delta" },
  });
  assert.equal(derivedCol.verdict.status, "invalid");
  assert.equal(derivedCol.verdict.code, "MEASURE_UNKNOWN");
  assert.equal(derivedCol.verdict.disposition, "retry_with_fix");
  assert.match(derivedCol.verdict.suggestion, /hc/);
  assert.deepEqual(
    derivedCol.capabilities.plottable_measures.map((m) => m.key),
    ["hc"],
  );

  const nonNumeric = resolvePresentation(payload, {
    plot: { kind: "rank", measure: "note" },
  });
  assert.equal(nonNumeric.verdict.status, "invalid");
  assert.equal(nonNumeric.verdict.code, "MEASURE_NOT_NUMERIC");
  assert.equal(nonNumeric.verdict.disposition, "retry_with_fix");
});

test("default_view table/kpi remembers valid plot while still rejecting invalid plot; explicit chart allows 2 axes", () => {
  const people = { symbol: "人" };
  const hiresCol = num("hires", "入职人数", { quantity: "flow", value_unit: people });
  const hcCol = num("hc", "月末在职人数", { quantity: "stock", value_unit: people });
  const payload = makePayload(
    [clockCol, hiresCol, hcCol],
    [
      row({ __clock_label: "2026-10", hires: 15, hc: 500 }),
      row({ __clock_label: "2026-11", hires: 12, hc: 508 }),
    ],
  );

  const auto = resolvePresentation(payload);
  assert.equal(auto.verdict.status, "ok");
  assert.equal(auto.verdict.mode, "table");

  const explicitChart = resolvePresentation(payload, { default_view: "chart" });
  assert.equal(explicitChart.verdict.status, "ok");
  assert.equal(explicitChart.verdict.mode, "chart");
  assert.deepEqual(explicitChart.verdict.plot, {
    kind: "series",
    layers: [
      { measure: "hires", mark: "bar", axis: 0 },
      { measure: "hc", mark: "line", axis: 1 },
    ],
  });

  const tableWithPlot = resolvePresentation(payload, {
    default_view: "table",
    plot: { kind: "series", layers: [{ measure: "hires" }, { measure: "hc" }] },
  });
  assert.equal(tableWithPlot.verdict.status, "ok");
  assert.equal(tableWithPlot.verdict.mode, "table");

  const tableWithBadPlot = resolvePresentation(payload, {
    default_view: "table",
    plot: { kind: "rank", measure: "hires" },
  });
  assert.equal(tableWithBadPlot.verdict.status, "invalid");
  assert.equal(tableWithBadPlot.verdict.code, "RANK_UNSUPPORTED");
});

test("legacy measure presentation maps cleanly to resolved plot and validates unknown columns", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const payload = makePayload(
    [orgDim, hcCol],
    [row({ org_name: "研发中心", hc: 300 }), row({ org_name: "产品中心", hc: 120 })],
  );
  const ok = resolvePresentation(payload, { measure: "hc" });
  assert.equal(ok.verdict.status, "ok");
  assert.equal(ok.verdict.mode, "chart");
  assert.deepEqual(ok.verdict.plot, { kind: "rank", measure: "hc", value: "current" });

  const missing = resolvePresentation(payload, { measure: "unknown_col" });
  assert.equal(missing.verdict.status, "invalid");
  assert.equal(missing.verdict.code, "MEASURE_UNKNOWN");
});

test("5-layer series passes Zod schema and resolves to TOO_MANY_MEASURES with ask_user", () => {
  const people = { symbol: "人" };
  const cols = [
    clockCol,
    ...Array.from({ length: 5 }, (_, i) =>
      num(`m_${i + 1}`, `指标${i + 1}`, { quantity: "flow", value_unit: people }),
    ),
  ];
  const rows = [
    row({ __clock_label: "2026-10", m_1: 1, m_2: 2, m_3: 3, m_4: 4, m_5: 5 }),
    row({ __clock_label: "2026-11", m_1: 2, m_2: 3, m_3: 4, m_4: 5, m_5: 6 }),
  ];
  const input = PresentationInputSchema.parse({
    plot: {
      kind: "series",
      layers: Array.from({ length: 5 }, (_, i) => ({ measure: `m_${i + 1}` })),
    },
  });
  const res = resolvePresentation(makePayload(cols, rows), input);
  assert.equal(res.verdict.status, "invalid");
  assert.equal(res.verdict.code, "TOO_MANY_MEASURES");
  assert.equal(res.verdict.disposition, "ask_user");
});

test("isMultiClockStructure stays true when 1 row clock exists but meta.clock_points has > 1 point", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const payload = makePayload(
    [clockCol, orgDim, hcCol],
    [
      row({ __clock_label: "2026-11", org_name: "研发中心", hc: 100 }),
      row({ __clock_label: "2026-11", org_name: "产品中心", hc: 50 }),
    ],
    { meta: { clock_points: ["2026-10", "2026-11"] } },
  );
  assert.equal(isMultiClockStructure(payload), true);

  const singleClockGrouped = makePayload(
    [clockCol, orgDim, hcCol],
    [
      row({ __clock_label: "2026-11", org_name: "研发中心", hc: 100 }),
      row({ __clock_label: "2026-11", org_name: "产品中心", hc: 50 }),
    ],
    { meta: { clock_points: ["2026-11"] } },
  );
  assert.equal(isMultiClockStructure(singleClockGrouped), false);
});

test("duplicate trend coordinates (ungrouped & grouped) reject series and auto-fallback to table", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });

  const dupUngrouped = makePayload(
    [clockCol, hcCol],
    [
      row({ __clock_label: "2026-10", hc: 100 }),
      row({ __clock_label: "2026-10", hc: 105 }),
      row({ __clock_label: "2026-11", hc: 110 }),
    ],
  );
  assert.equal(hasUniqueTrendCoordinates(dupUngrouped.rows, clockCol, []), false);
  const explicitUngrouped = resolvePresentation(dupUngrouped, {
    plot: { kind: "series", layers: [{ measure: "hc" }] },
  });
  assert.equal(explicitUngrouped.capabilities.kinds.includes("series"), false);
  assert.equal(explicitUngrouped.verdict.status, "invalid");
  assert.equal(explicitUngrouped.verdict.code, "SERIES_UNSUPPORTED");
  assert.match(explicitUngrouped.verdict.message, /重复的时点坐标/);
  const autoUngrouped = resolvePresentation(dupUngrouped);
  assert.equal(autoUngrouped.verdict.status, "ok");
  assert.equal(autoUngrouped.verdict.mode, "table");

  const dupGrouped = makePayload(
    [clockCol, orgDim, hcCol],
    [
      row({ __clock_label: "2026-10", org_name: "研发中心", hc: 100 }),
      row({ __clock_label: "2026-10", org_name: "研发中心", hc: 105 }),
      row({ __clock_label: "2026-11", org_name: "研发中心", hc: 110 }),
    ],
  );
  assert.equal(hasUniqueTrendCoordinates(dupGrouped.rows, clockCol, [orgDim]), false);
  const explicitGrouped = resolvePresentation(dupGrouped, {
    plot: { kind: "series", layers: [{ measure: "hc" }] },
  });
  assert.equal(explicitGrouped.verdict.status, "invalid");
  assert.equal(explicitGrouped.verdict.code, "SERIES_UNSUPPORTED");
  const autoGrouped = resolvePresentation(dupGrouped);
  assert.equal(autoGrouped.verdict.status, "ok");
  assert.equal(autoGrouped.verdict.mode, "table");

  const suppressedGrouped = makePayload(
    [clockCol, orgDim, hcCol],
    [
      row({ __clock_label: "2026-10", org_name: { suppressed: true }, hc: 10 }),
      row({ __clock_label: "2026-10", org_name: { suppressed: true }, hc: 12 }),
      row({ __clock_label: "2026-11", org_name: "研发中心", hc: 100 }),
    ],
  );
  assert.equal(hasUniqueTrendCoordinates(suppressedGrouped.rows, clockCol, [orgDim]), true);
});

test("grouped trend with 9 groups where default top-6 window has only 1 clock returns insufficient_data(one_clock)", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const rows: KernelRow[] = [
    ...Array.from({ length: 8 }, (_, i) =>
      row({ __clock_label: "2026-11", org_name: `组织${i + 1}`, hc: (8 - i) * 100 }),
    ),
    row({ __clock_label: "2026-10", org_name: "组织9", hc: 10 }),
  ];
  const payload = makePayload([clockCol, orgDim, hcCol], rows, {
    meta: { clock_points: ["2026-10", "2026-11"] },
  });

  const selected = selectTrendGroupKeys(rows, clockCol, orgDim, "hc", ["2026-10", "2026-11"]);
  assert.equal(selected.length, 6);
  assert.ok(!selected.includes("string:组织9"));

  const explicit = resolvePresentation(payload, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  });
  assert.equal(explicit.verdict.status, "insufficient_data");
  assert.equal(explicit.verdict.reason, "one_clock");
  assert.equal(explicit.verdict.fallback, "table");
  assert.deepEqual(explicit.verdict.plot, {
    kind: "series",
    layers: [{ measure: "hc", mark: "line", axis: 0 }],
  });

  const auto = resolvePresentation(payload);
  assert.equal(auto.verdict.status, "ok");
  assert.equal(auto.verdict.mode, "table");
});

test("empty or all-suppressed/null YoY rank(delta) returns insufficient_data with plot; structural incompatibility still returns DELTA_UNAVAILABLE", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const pair = [
    { current: { key: "hc", title: "在职人数" }, reference: { key: "hc", title: "在职人数" } },
  ];
  const reqDelta: ViewPresentation = { plot: { kind: "rank", measure: "hc", value: "delta" } };

  const emptyCurrent = makePayload([orgDim, hcCol], [], {
    comparison: {
      comparable: false,
      reference_run_id: "ref_1",
      reference_row_count: 2,
      suppressed_delta_count: 0,
      note: "当前侧结果为空（0 行），无法对比",
      measure_pairs: pair,
      deltas: [],
    },
  });
  const rEmpty = resolvePresentation(emptyCurrent, reqDelta);
  assert.equal(rEmpty.verdict.status, "insufficient_data");
  assert.equal(rEmpty.verdict.reason, "empty");
  assert.equal(rEmpty.verdict.fallback, "empty");
  assert.deepEqual(rEmpty.verdict.plot, { kind: "rank", measure: "hc", value: "delta" });

  const emptyRef = makePayload(
    [orgDim, hcCol],
    [row({ org_name: "研发中心", hc: 100 }), row({ org_name: "产品中心", hc: 50 })],
    {
      comparison: {
        comparable: false,
        reference_run_id: "ref_2",
        reference_row_count: 0,
        suppressed_delta_count: 0,
        note: "对照侧结果为空（0 行），无法对比",
        measure_pairs: pair,
        deltas: [],
      },
    },
  );
  const rEmptyRef = resolvePresentation(emptyRef, reqDelta);
  assert.equal(rEmptyRef.verdict.status, "insufficient_data");
  assert.equal(rEmptyRef.verdict.reason, "no_readings");
  assert.equal(rEmptyRef.verdict.fallback, "table");
  assert.deepEqual(rEmptyRef.verdict.plot, { kind: "rank", measure: "hc", value: "delta" });

  const suppressedDeltas = makePayload(
    [orgDim, hcCol],
    [
      row({ org_name: "研发中心", hc: { suppressed: true } }),
      row({ org_name: "产品中心", hc: { suppressed: true } }),
    ],
    {
      comparison: {
        comparable: false,
        reference_run_id: "ref_3",
        reference_row_count: 2,
        suppressed_delta_count: 2,
        note: "可对齐的数值都受最小样本量保护而隐藏，无法计算差值",
        measure_pairs: pair,
        deltas: [],
      },
    },
  );
  const rSupp = resolvePresentation(suppressedDeltas, reqDelta);
  assert.equal(rSupp.verdict.status, "insufficient_data");
  assert.equal(rSupp.verdict.reason, "no_readings");
  assert.deepEqual(rSupp.verdict.plot, { kind: "rank", measure: "hc", value: "delta" });

  const nullDeltas = makePayload(
    [orgDim, hcCol],
    [row({ org_name: "研发中心", hc: 100 }), row({ org_name: "产品中心", hc: 50 })],
    {
      comparison: {
        comparable: false,
        reference_run_id: "ref_4",
        reference_row_count: 2,
        suppressed_delta_count: 0,
        unpaired_value_count: 2,
        note: "可对齐的数值至少有一侧为空，无法计算差值",
        measure_pairs: pair,
        deltas: [],
      },
    },
  );
  const rNull = resolvePresentation(nullDeltas, reqDelta);
  assert.equal(rNull.verdict.status, "insufficient_data");
  assert.equal(rNull.verdict.reason, "no_readings");
  assert.deepEqual(rNull.verdict.plot, { kind: "rank", measure: "hc", value: "delta" });

  const structuralMismatch = makePayload(
    [orgDim, hcCol],
    [row({ org_name: "研发中心", hc: 100 }), row({ org_name: "产品中心", hc: 50 })],
    {
      comparison: {
        comparable: false,
        reference_run_id: "ref_5",
        reference_row_count: 2,
        suppressed_delta_count: 0,
        note: "两侧数值单位无法对齐，不能直接相减",
        measure_pairs: pair,
        deltas: [],
      },
    },
  );
  const rStruct = resolvePresentation(structuralMismatch, reqDelta);
  assert.equal(rStruct.verdict.status, "invalid");
  assert.equal(rStruct.verdict.code, "DELTA_UNAVAILABLE");

  const unavailableRef = makePayload(
    [orgDim, hcCol],
    [row({ org_name: "研发中心", hc: 100 }), row({ org_name: "产品中心", hc: 50 })],
    {
      comparison: {
        comparable: false,
        reference_row_count: 0,
        suppressed_delta_count: 0,
        note: "对照期无法计算",
        measure_pairs: [],
        deltas: [],
      },
    },
  );
  const rUnavailable = resolvePresentation(unavailableRef, reqDelta);
  assert.equal(rUnavailable.verdict.status, "invalid");
  assert.equal(rUnavailable.verdict.code, "DELTA_UNAVAILABLE");
});

test("分轴与量纲计数满足尺度/单位严格匹配且与指标顺序无关", () => {
  const ofKinds = (...kinds: (QuantityKind | undefined)[]) =>
    kinds.map((quantity) => ({ quantity }));
  const stock = { quantity: "stock" } as const;
  const books = { ...stock, value_unit: { symbol: "册" } };
  const copies = { ...stock, value_unit: { scale: "万", symbol: "册" } } as const;
  const shared = { value_unit: { symbol: "册", scale: "万" } } as const;
  const people = { ...stock, value_unit: { symbol: "人" } };
  assert.deepEqual(assignAxes([people, shared, copies]), [0, 1, 1]);
  assert.deepEqual(assignAxes([books, copies]), [0, 1]);
  assert.deepEqual(assignAxes([books, stock]), [0, 1]);
  assert.equal(unitCount([people, books, copies]), 3);
  assert.equal(plotsTogether([people, books, copies], false), false);
  const perReader = { quantity: "rate", value_unit: { symbol: "册/人" } } as const;
  assert.deepEqual(assignAxes([perReader, { quantity: "rate", value_unit: "percent" }]), [0, 1]);

  const orders = <T>(items: T[]): T[][] =>
    items.length < 2
      ? [items]
      : items.flatMap((item, i) =>
          orders(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]),
        );
  for (const kinds of [
    [undefined, "stock", "flow"],
    [undefined, undefined, "stock", "rate"],
    [undefined, "rate", "duration"],
    [undefined, "stock", "flow", "rate"],
  ] as (QuantityKind | undefined)[][]) {
    const counts = new Set(orders(kinds).map((order) => unitCount(ofKinds(...order))));
    assert.equal(counts.size, 1, `${kinds}`);
    for (const order of orders(kinds)) {
      if (unitCount(ofKinds(...order)) > 2) continue;
      const axes = assignAxes(ofKinds(...order));
      for (const axis of [0, 1]) {
        const concrete = order.filter((kind, i) => kind !== undefined && axes[i] === axis);
        assert.ok(new Set(concrete).size <= 1, `${order} -> ${axes}`);
      }
    }
  }
  assert.equal(unitCount(ofKinds(undefined, undefined)), 1);
  assert.equal(unitCount([]), 0);
  assert.equal(
    plotsTogether(ofKinds(...Array<QuantityKind>(MAX_MULTI_MEASURES).fill("stock")), false),
    true,
  );
  assert.equal(
    plotsTogether(ofKinds(...Array<QuantityKind>(MAX_MULTI_MEASURES + 1).fill("stock")), false),
    false,
  );
});

test("事业部 vs 部门分组且对照为空的 rank(delta) 返回 DELTA_UNAVAILABLE；0 行宽表请求 chart 仍拦截超承载", () => {
  const orgDim = dim("organization_name", "事业部");
  const deptDim = dim("department_name", "部门");
  const hcCol = num("hc", "在职人数", { quantity: "stock", value_unit: { symbol: "人" } });
  const makeCard = (columns: OutputColumn[], rows: KernelRow[], run_id: string) =>
    ({
      run_id,
      title: "在职人数",
      trust_badge: "certified",
      clock: { kind: "point", at: "2026-11" },
      publication_version: "v1",
      effective_watermarks: {},
      view_spec: { id: "v", title: "在职人数", space: "personal", metrics: [{ unit_id: "hc" }] },
      columns,
      rows,
      meta: {
        vintage: "v1",
        clock_points: ["2026-11"],
        effective_watermarks: {},
        suppressed_cell_count: 0,
      },
      reading: {
        uses: {
          hc: {
            unit_id: "hc",
            version: "1",
            title: "在职人数",
            measure_key: "hc",
            bound_args: {},
          },
        },
      },
      run_facts: {
        bound_params: {},
        clock_points: ["2026-11"],
        watermarks: [],
        view_filters: [],
        gates: [],
      },
      can_drilldown: false,
    }) as unknown as CrystalBoxPayload;

  const current = makeCard(
    [orgDim, hcCol],
    [row({ organization_name: "研发中心", hc: 100 })],
    "r_cur",
  );
  const emptyDiffDimRef = makeCard([deptDim, hcCol], [], "r_ref");
  const aligned = alignComparison(current, emptyDiffDimRef, {
    kind: "run",
    current_label: "按事业部",
    reference_label: "按部门",
  });
  assert.equal(aligned.comparable, false);
  assert.equal(aligned.structurally_incompatible, true);
  assert.match(aligned.note ?? "", /分组维度不同/);

  const deltaRes = resolvePresentation(
    { ...current, comparison: aligned },
    { plot: { kind: "rank", measure: "hc", value: "delta" } },
  );
  assert.equal(deltaRes.verdict.status, "invalid");
  assert.equal(deltaRes.verdict.code, "DELTA_UNAVAILABLE");

  const people = { symbol: "人" };
  const sixCols = [
    clockCol,
    ...Array.from({ length: 6 }, (_, i) =>
      num(`m_${i + 1}`, `指标${i + 1}`, { quantity: "flow", value_unit: people }),
    ),
  ];
  const emptySixTrend = makePayload(sixCols, [], {
    meta: { clock_points: ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"] },
  });
  const sixChart = resolvePresentation(emptySixTrend, { default_view: "chart" });
  assert.equal(sixChart.verdict.status, "invalid");
  assert.equal(sixChart.verdict.code, "TOO_MANY_MEASURES");
  assert.equal(sixChart.verdict.disposition, "ask_user");

  const emptyThreeAxes = makePayload(
    [
      clockCol,
      num("hc", "在职人数", { quantity: "stock", value_unit: people }),
      num("rate", "离职率", { quantity: "rate", value_unit: "percent" }),
      num("tenure", "司龄", { quantity: "duration", value_unit: { symbol: "年" } }),
    ],
    [],
    { meta: { clock_points: ["2026-10", "2026-11"] } },
  );
  const threeAxesChart = resolvePresentation(emptyThreeAxes, { default_view: "chart" });
  assert.equal(threeAxesChart.verdict.status, "invalid");
  assert.equal(threeAxesChart.verdict.code, "TOO_MANY_AXES");
  assert.equal(threeAxesChart.verdict.disposition, "ask_user");
});

test("39 行按年龄升序仅第 39 行有差值时，默认 Top-15 返回 insufficient_data(no_readings)，showAllCategories 返回 ok", () => {
  const ageDim = dim("age", "年龄");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const rows = Array.from({ length: 39 }, (_, i) => row({ age: `${21 + i}岁`, hc: 10 + i }));
  const payload = makePayload([ageDim, hcCol], rows, {
    view_spec: { sort: [{ column: "age", direction: "asc" }] },
    comparison: {
      comparable: true,
      reference_run_id: "ref_yoy",
      reference_row_count: 39,
      suppressed_delta_count: 38,
      measure_pairs: [
        { current: { key: "hc", title: "在职人数" }, reference: { key: "hc", title: "在职人数" } },
      ],
      deltas: [
        {
          measure_key: "hc",
          key_values: { age: "59岁" },
          diff: 5,
        },
      ],
    },
  });
  const req: ViewPresentation = { plot: { kind: "rank", measure: "hc", value: "delta" } };

  const top15 = resolvePresentation(payload, req);
  assert.equal(top15.verdict.status, "insufficient_data");
  assert.equal(top15.verdict.reason, "no_readings");
  assert.equal(top15.verdict.fallback, "table");
  assert.match(top15.verdict.message, /前 15 项.*39/);
  assert.deepEqual(top15.verdict.plot, { kind: "rank", measure: "hc", value: "delta" });

  const all39 = resolvePresentation(payload, req, { showAllCategories: true });
  assert.equal(all39.verdict.status, "ok");
  assert.equal(all39.verdict.mode, "chart");
});

test("9 组分组趋势默认前 6 组仅 1 期，手动 selectedSeries 加入第 9 组后返回 ok", () => {
  const orgDim = dim("org_name", "组织");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const rows: KernelRow[] = [
    ...Array.from({ length: 8 }, (_, i) =>
      row({ __clock_label: "2026-11", org_name: `组织${i + 1}`, hc: (8 - i) * 100 }),
    ),
    row({ __clock_label: "2026-10", org_name: "组织9", hc: 10 }),
    row({ __clock_label: "2026-11", org_name: "组织9", hc: 12 }),
  ];
  const payload = makePayload([clockCol, orgDim, hcCol], rows, {
    meta: { clock_points: ["2026-10", "2026-11"] },
  });
  const req: ViewPresentation = {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  };

  const defaultWin = resolvePresentation(payload, req);
  assert.equal(defaultWin.verdict.status, "insufficient_data");
  assert.equal(defaultWin.verdict.reason, "one_clock");

  const withGroup9 = resolvePresentation(payload, req, {
    selectedSeries: ["组织1", "组织2", "组织9"],
  });
  assert.equal(withGroup9.verdict.status, "ok");
  assert.equal(withGroup9.verdict.mode, "chart");
});

test("department_id + department_name 0 行时仍判定 1 个语义维度，真正独立双维度 0 行仍拒为 SERIES_UNSUPPORTED", () => {
  const deptId = dim("department_id", "部门编码");
  const deptName = dim("department_name", "部门名称");
  const orgName = dim("organization_name", "组织");
  const workLoc = dim("work_location", "工作地");
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const clocks = ["2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11"];
  const req: ViewPresentation = {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "bar" }] },
  };

  const codePairEmpty = makePayload([clockCol, deptId, deptName, hcCol], [], {
    meta: { clock_points: clocks },
  });
  assert.deepEqual(
    semanticDimensions(codePairEmpty.columns, codePairEmpty.rows).map((c) => c.key),
    ["department_name"],
  );
  const codePairRes = resolvePresentation(codePairEmpty, req);
  assert.equal(codePairRes.verdict.status, "insufficient_data");
  assert.equal(codePairRes.verdict.reason, "empty");

  const trueTwoDimsEmpty = makePayload([clockCol, orgName, workLoc, hcCol], [], {
    meta: { clock_points: clocks },
  });
  assert.deepEqual(
    semanticDimensions(trueTwoDimsEmpty.columns, trueTwoDimsEmpty.rows).map((c) => c.key),
    ["organization_name", "work_location"],
  );
  const twoDimsRes = resolvePresentation(trueTwoDimsEmpty, req);
  assert.equal(twoDimsRes.verdict.status, "invalid");
  assert.equal(twoDimsRes.verdict.code, "SERIES_UNSUPPORTED");
});

test("有序维度带 limit 且按指标排序时禁止连折线（LINE_REQUIRES_ORDER），无 limit 或按自身排序允许折线", () => {
  const ageBand = dim("age_band", "年龄段", ["25以下", "25-34", "35-44", "45-54", "55以上"]);
  const hcCol = num("hc", "在职人数", { quantity: "stock" });
  const rows = [
    row({ age_band: "35-44", hc: 500 }),
    row({ age_band: "45-54", hc: 320 }),
    row({ age_band: "25-34", hc: 280 }),
  ];

  const limitedByMeasure = makePayload([ageBand, hcCol], rows, {
    view_spec: { sort: [{ column: "hc", direction: "desc" }], limit: 3 },
  });
  const rejected = resolvePresentation(limitedByMeasure, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  });
  assert.equal(rejected.capabilities.line_allowed, false);
  assert.equal(rejected.verdict.status, "invalid");
  assert.equal(rejected.verdict.code, "LINE_REQUIRES_ORDER");

  const fullByMeasure = makePayload([ageBand, hcCol], rows, {
    view_spec: { sort: [{ column: "hc", direction: "desc" }] },
  });
  const allowedFull = resolvePresentation(fullByMeasure, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  });
  assert.equal(allowedFull.capabilities.line_allowed, true);
  assert.equal(allowedFull.verdict.status, "ok");

  const limitedBySelf = makePayload([ageBand, hcCol], rows, {
    view_spec: { sort: [{ column: "age_band", direction: "asc" }], limit: 3 },
  });
  const allowedPrefix = resolvePresentation(limitedBySelf, {
    plot: { kind: "series", layers: [{ measure: "hc", mark: "line" }] },
  });
  assert.equal(allowedPrefix.capabilities.line_allowed, true);
  assert.equal(allowedPrefix.verdict.status, "ok");
});

test("多指标分类全部受保护时 default_view: chart 返回 insufficient_data(no_readings) 而非 SERIES_UNSUPPORTED", () => {
  const dept = dim("department_name", "部门");
  const invited = num("q12_invited", "受邀人数", { quantity: "stock" });
  const responded = num("q12_responded", "作答人数", { quantity: "stock" });
  const suppressedRows = ["信息技术", "法务合规", "财务"].map((d) => ({
    department_name: { value: d },
    q12_invited: { value: null, suppressed: true as const },
    q12_responded: { value: null, suppressed: true as const },
  }));
  const payload = makePayload([dept, invited, responded], suppressedRows);

  const res = resolvePresentation(payload, { default_view: "chart" });
  assert.equal(res.verdict.status, "insufficient_data");
  assert.equal(res.verdict.reason, "no_readings");
  assert.equal(res.verdict.fallback, "table");
  assert.deepEqual(res.verdict.plot, {
    kind: "series",
    layers: [
      { measure: "q12_invited", mark: "bar", axis: 0 },
      { measure: "q12_responded", mark: "bar", axis: 0 },
    ],
  });

  const tooManyRows = Array.from({ length: 13 }, (_, i) =>
    row({ department_name: `部门${i}`, q12_invited: 10, q12_responded: 8 }),
  );
  const overCap = resolvePresentation(makePayload([dept, invited, responded], tooManyRows), {
    default_view: "chart",
  });
  assert.equal(overCap.verdict.status, "invalid");
  assert.equal(overCap.verdict.code, "SERIES_UNSUPPORTED");
  assert.equal(overCap.verdict.disposition, "ask_user");
});

test("同名趋势分组（真实字符串「未分类」与 null）按结构化分组键精准区分", () => {
  const org = dim("org", "组织");
  const hc = num("hc", "在职人数", { quantity: "stock" });
  const rows: KernelRow[] = [
    ...Array.from({ length: 7 }, (_, i) =>
      row({ __clock_label: "2026-11", org: `组${i + 1}`, hc: 100 - i }),
    ),
    row({ __clock_label: "2026-10", org: "未分类", hc: 10 }),
    row({ __clock_label: "2026-11", org: "未分类", hc: 15 }),
    row({ __clock_label: "2026-11", org: null, hc: 5 }),
  ];
  const payload = makePayload([clockCol, org, hc], rows, {
    meta: { clock_points: ["2026-10", "2026-11"] },
  });

  const withWorded = resolvePresentation(
    payload,
    { plot: { kind: "series", layers: [{ measure: "hc" }] } },
    { selectedSeries: ["string:组1", "string:未分类"] },
  );
  assert.equal(withWorded.verdict.status, "ok");

  const withNull = resolvePresentation(
    payload,
    { plot: { kind: "series", layers: [{ measure: "hc" }] } },
    { selectedSeries: ["string:组1", "object:null"] },
  );
  assert.equal(withNull.verdict.status, "insufficient_data");
  assert.equal(withNull.verdict.reason, "one_clock");
});

test("两侧排行受 limit 截断无交集时，rank(delta) 归入 insufficient_data 并保留声明", () => {
  const orgDim = dim("organization_name", "事业部");
  const hcCol = num("hc", "在职人数", { quantity: "stock", value_unit: { symbol: "人" } });
  const makeCard = (org: string, value: number, run_id: string, dir: "asc" | "desc") =>
    ({
      run_id,
      title: "在职人数",
      trust_badge: "certified",
      clock: { kind: "point", at: "2026-11" },
      publication_version: "v1",
      effective_watermarks: {},
      view_spec: {
        id: "v",
        title: "在职人数",
        space: "personal",
        metrics: [{ unit_id: "hc" }],
        sort: [{ column: "hc", direction: dir }],
        limit: 1,
      },
      columns: [orgDim, hcCol],
      rows: [row({ organization_name: org, hc: value })],
      meta: {
        vintage: "v1",
        clock_points: ["2026-11"],
        effective_watermarks: {},
        suppressed_cell_count: 0,
      },
      reading: {
        uses: {
          hc: {
            unit_id: "hc",
            version: "1",
            title: "在职人数",
            measure_key: "hc",
            bound_args: {},
          },
        },
      },
      run_facts: {
        bound_params: {},
        clock_points: ["2026-11"],
        watermarks: [],
        view_filters: [],
        gates: [],
      },
      can_drilldown: false,
    }) as unknown as CrystalBoxPayload;

  const current = makeCard("研发中心", 500, "r_top", "desc");
  const reference = makeCard("行政部", 20, "r_bottom", "asc");
  const aligned = alignComparison(current, reference, {
    kind: "run",
    current_label: "前1",
    reference_label: "后1",
  });
  assert.equal(aligned.comparable, false);
  assert.equal(aligned.structurally_incompatible, undefined);
  assert.equal(aligned.unmatched_limited_count, 2);

  const res = resolvePresentation(
    { ...current, comparison: aligned },
    { plot: { kind: "rank", measure: "hc", value: "delta" } },
  );
  assert.equal(res.verdict.status, "insufficient_data");
  assert.equal(res.verdict.reason, "no_readings");
  assert.deepEqual(res.verdict.plot, { kind: "rank", measure: "hc", value: "delta" });
  assert.match(res.verdict.message, /无交集/);
});
