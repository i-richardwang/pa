import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  CrystalBoxPayload,
  KernelCell,
  OutputColumn,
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
  const stage = resolveStagePresentation(sparse, { measureKey: "days" });
  assert.ok(stage.modes.includes("chart"));
  assert.deepEqual([stage.mode, stage.shown], ["chart", "table"]);
  assert.equal(stage.compiled?.undrawable, "one_clock");
  assert.equal(stage.compiled?.measureOptions.length, 2);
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
  assert.deepEqual(staged(net, { measureKey: "hires" }), ["chart", "hires"]);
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
  assert.deepEqual(resolveStagePresentation(sparse).drawing, { mode: "chart", measureKey: "hc" });
  assert.deepEqual(resolveStagePresentation(flows).drawing, { mode: "chart" });
  const { drawing } = resolveStagePresentation(sparse);
  assert.deepEqual(staged(sparse, drawing), ["chart", "hc"]);
  const led = { ...sparse, primary_measure: "days" };
  assert.deepEqual(resolveStagePresentation(led).drawing, { mode: "chart", measureKey: "days" });
});

test("只有读者自己选过的呈现才会存下来，自动判断与视图原有的设置都不算", () => {
  const chosen = (payload: CrystalBoxPayload, choices?: StageChoices) =>
    resolveStagePresentation(payload, choices).chosen;
  for (const payload of [byOrg, flows, prefer(flows, { default_view: "chart", measure: "net" })]) {
    assert.equal(chosen(payload), undefined);
    assert.equal(chosen(payload, { showAllCategories: true, deltaOnly: true }), undefined);
  }
  assert.deepEqual(chosen(flows, { mode: "table" }), { default_view: "table" });
  assert.deepEqual(chosen(flows, { mode: "kpi" }), { default_view: "kpi" });
  assert.deepEqual(chosen(flows, { mode: "chart" }), { default_view: "chart" });
  assert.deepEqual(chosen(flows, { mode: "chart", measureKey: "net" }), {
    default_view: "chart",
    measure: "net",
  });
  const net = prefer(flows, { default_view: "chart", measure: "net" });
  assert.deepEqual(chosen(net, { measureKey: "hires" }), {
    default_view: "chart",
    measure: "hires",
  });
  assert.deepEqual(chosen(net, { mode: "chart" }), { default_view: "chart" });
});

test("存下的呈现重开后与保存时所见一致", () => {
  for (const payload of [byOrg, flows, sparse])
    for (const choices of [
      { mode: "table" },
      { mode: "kpi" },
      resolveStagePresentation(payload).drawing,
      { mode: "chart", measureKey: payload.columns.at(-1)!.key },
    ] satisfies StageChoices[]) {
      const seen = resolveStagePresentation(payload, choices);
      assert.deepEqual(staged(prefer(payload, seen.chosen!)), staged(payload, choices));
    }
});

test("读者的选择只跟着同一结构走：结构不变时原样保留，变了只留呈现方式与仍在的指标", () => {
  const picked = {
    ...scopeChoices(sparse, null),
    mode: "chart" as const,
    measureKey: "days",
    showAllCategories: true,
    selectedSeries: ["A"],
    deltaOnly: true,
  };
  const again = { ...sparse, run_id: "run-2", rows: sparse.rows.toReversed() };
  assert.equal(scopeChoices(again, picked), picked);

  const regrouped = {
    ...sparse,
    columns: sparse.columns.map((c) => (c.key === "org" ? dimension("dept") : c)),
  };
  const pointInTime = { ...sparse, rows: sparse.rows.slice(0, 2) };
  const compared = {
    ...sparse,
    comparison: { kind: "yoy", deltas: [] } as unknown as CrystalBoxPayload["comparison"],
  };
  for (const payload of [regrouped, pointInTime, compared]) {
    const { structure, ...kept } = scopeChoices(payload, picked);
    assert.notEqual(structure, picked.structure);
    assert.deepEqual(kept, { mode: "chart", measureKey: "days" });
  }
  const without = { ...sparse, columns: sparse.columns.filter((c) => c.key !== "days") };
  assert.equal(scopeChoices(without, picked).measureKey, undefined);
});

test("空列不能作为已画全，单列与完整图的偏好在数据恢复时仍生效", () => {
  const complete = monthly([measure("hires", "flow"), measure("leavers", "flow")]);
  const sparse = {
    ...complete,
    rows: complete.rows.map((row) => ({ ...row, leavers: { value: null } })),
  };
  const choice = { mode: "chart" } as const;
  const fallback = resolveStagePresentation(sparse, choice);
  assert.equal(fallback.shown, "table");
  assert.equal(fallback.chartUnavailable, true);
  assert.deepEqual(fallback.chosen, { default_view: "chart" });
  assert.equal(resolveStagePresentation(prefer(sparse, fallback.chosen!)).shown, "table");
  assert.deepEqual(fallback.drawing, { mode: "chart", measureKey: "hires" });
  const one = resolveStagePresentation(sparse, fallback.drawing);
  assert.equal(one.compiled?.together, false);
  assert.deepEqual(one.chosen, { default_view: "chart", measure: "hires" });
  assert.deepEqual(staged(prefer(complete, fallback.chosen!)), ["chart", undefined]);
  assert.deepEqual(staged(prefer(complete, one.chosen!)), ["chart", "hires"]);
});
