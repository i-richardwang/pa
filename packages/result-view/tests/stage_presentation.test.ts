import assert from "node:assert/strict";
import { test } from "node:test";
import type { CrystalBoxPayload, KernelCell, OutputColumn } from "@pa/kernel/protocol";
import { resolveStagePresentation, scopeChoices } from "../src/compiler/stage_presentation.ts";

const dimension = (key: string): OutputColumn => ({
  key,
  title: key,
  role: "dimension",
  scalar: "string",
  suppressible: false,
});
const measure = (key: string): OutputColumn => ({
  key,
  title: key,
  role: "measure",
  scalar: "number",
  quantity: key === "hc" ? "stock" : "duration",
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
    rows: rows.map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, { value }])),
    ),
    meta: { clock_points: ["2026-10", "2026-11"], censored_counts: [] },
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
const prefer = (
  payload: CrystalBoxPayload,
  default_view: "chart" | "table" | "kpi",
): CrystalBoxPayload => ({
  ...payload,
  view_spec: { ...payload.view_spec, presentation: { default_view } },
});

test("呈现只有一个答案：选中的方式与屏幕上的内容由同一次判定给出", () => {
  const shown = (payload: CrystalBoxPayload, choices = {}) => {
    const { mode, shown } = resolveStagePresentation(payload, choices);
    return [mode, shown];
  };
  assert.deepEqual(shown(card([measure("hc")], [])), ["kpi", "empty"]);
  assert.deepEqual(shown(card([measure("hc")], [{ hc: 3 }])), ["kpi", "kpi"]);
  assert.deepEqual(shown(byOrg), ["chart", "chart"]);
  assert.deepEqual(shown(byOrg, { mode: "table" }), ["table", "table"]);
  assert.deepEqual(shown(prefer(byOrg, "kpi")), ["kpi", "kpi"]);
  const pivot = card(
    [dimension("org"), dimension("level"), measure("hc")],
    ["P5", "P6"].map((level) => ({ org: "A", level, hc: 3 })),
  );
  assert.deepEqual(shown(pivot), ["chart", "matrix"]);
});

test("画不出图时不提供图表，要求的图表落到表格而非指标卡", () => {
  const duplicated = { ...byOrg, rows: [...byOrg.rows, byOrg.rows[0]!] };
  for (const choices of [{}, { mode: "chart" as const }]) {
    const stage = resolveStagePresentation(prefer(duplicated, "chart"), choices);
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
