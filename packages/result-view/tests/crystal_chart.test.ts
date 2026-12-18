import assert from "node:assert/strict";
import { test } from "node:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { compileCrystalChart } from "../src/compiler/crystal_chart.ts";

function basePayload(patch: Partial<CrystalBoxPayload>): CrystalBoxPayload {
  return {
    run_id: "run-ordered",
    trust_badge: "certified",
    unit_id: "workforce_structure_by_level",
    unit_version: "1",
    title: "职级结构",
    clock: { kind: "point", at: "2026-11" },
    publication_version: "v1",
    effective_watermarks: { employee_snapshot: "2026-11" },
    columns: [],
    rows: [],
    meta: {
      vintage: "v1",
      clock_points: ["2026-11"],
      effective_watermarks: { employee_snapshot: "2026-11" },
      censored_counts: [],
      suppressed_cell_count: 0,
    },
    narrative: {
      title: "职级结构",
      trust_badge: "certified",
      caliber: {
        metrics: [],
        scope: [],
        filters: [],
        time_and_org: "",
        notices: [],
        watermarks: [],
      },
      effective_dates: {},
      steps: [],
    },
    hybrid_unit: {
      id: "workforce_structure_by_level",
      title: "职级结构",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [{ id: "s", op: "scan", source: "x", time: "at(clock)" }],
      output: "s",
    },
    params: {},
    param_defs: [],
    can_drilldown: true,
    ...patch,
  };
}

test("compileCrystalChart sorts categorical bars by ordered_values while preserving sourceRows indices", () => {
  const payload = basePayload({
    columns: [
      {
        key: "job_level_band",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: ["初级", "中级", "高级", "专家"],
        suppressible: false,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    // Deliberately scrambled row order (UTF-8 alphabetical order)
    rows: [
      { job_level_band: { value: "中级" }, active_headcount: { value: 838 } },
      { job_level_band: { value: "专家" }, active_headcount: { value: 137 } },
      { job_level_band: { value: "初级" }, active_headcount: { value: 420 } },
      { job_level_band: { value: "其他" }, active_headcount: { value: 12 } },
      { job_level_band: { value: "高级" }, active_headcount: { value: 580 } },
    ],
  });

  const compiled = compileCrystalChart(payload);
  assert.ok(compiled);
  assert.deepEqual(compiled.chart.model.categories, ["初级", "中级", "高级", "专家", "其他"]);
  assert.deepEqual(compiled.chart.model.legend[0]?.values, [420, 838, 580, 137, 12]);
  // Original payload.rows indices preserved for click-to-drilldown!
  assert.deepEqual(
    compiled.chart.model.records?.points[0]?.map((p) => p?.row),
    [2, 0, 4, 1, 3],
  );
});

test("compileCrystalChart sorts multi-clock series legends by ordered_values", () => {
  const payload = basePayload({
    clock: { kind: "series", points: ["2026-10", "2026-11"] },
    meta: {
      vintage: "v1",
      clock_points: ["2026-10", "2026-11"],
      effective_watermarks: { employee_snapshot: "2026-11" },
      censored_counts: [],
      suppressed_cell_count: 0,
    },
    columns: [
      {
        key: "__clock_label",
        title: "观察时点",
        scalar: "string",
        role: "clock",
        suppressible: false,
      },
      {
        key: "job_level_band",
        title: "职级",
        scalar: "string",
        role: "dimension",
        ordered_values: ["初级", "中级", "高级"],
        suppressible: false,
      },
      {
        key: "active_headcount",
        title: "在职人数",
        scalar: "number",
        role: "measure",
        quantity: "stock",
        suppressible: false,
      },
    ],
    rows: [
      {
        __clock_label: { value: "2026-10" },
        job_level_band: { value: "高级" },
        active_headcount: { value: 50 },
      },
      {
        __clock_label: { value: "2026-10" },
        job_level_band: { value: "初级" },
        active_headcount: { value: 20 },
      },
      {
        __clock_label: { value: "2026-11" },
        job_level_band: { value: "高级" },
        active_headcount: { value: 55 },
      },
      {
        __clock_label: { value: "2026-11" },
        job_level_band: { value: "初级" },
        active_headcount: { value: 25 },
      },
    ],
  });

  const compiled = compileCrystalChart(payload);
  assert.ok(compiled);
  assert.deepEqual(
    compiled.chart.model.legend.map((s) => s.name),
    ["初级", "高级"],
  );
});

test("compileCrystalChart defaults to primary_measure when multiple measures exist", () => {
  const payload = basePayload({
    primary_measure: "attrition_90d_rate",
    clock: { kind: "range", from: "2026-10", to: "2026-11", grain: "month" },
    meta: {
      clock_points: ["2026-10", "2026-11"],
      suppressed_cell_count: 0,
      censored_counts: [],
      effective_watermarks: {},
      vintage: "v1",
    },
    columns: [
      {
        key: "__clock_label",
        title: "观察时点",
        scalar: "string",
        role: "clock",
        suppressible: false,
      },
      {
        key: "organization_name",
        title: "组织",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      {
        key: "mature_hires",
        title: "成熟入职人数",
        scalar: "number",
        role: "measure",
        quantity: "flow",
        suppressible: false,
      },
      {
        key: "attrition_90d_rate",
        title: "入职 90 天流失率",
        scalar: "number",
        role: "measure",
        quantity: "rate",
        suppressible: false,
      },
    ],
    rows: [
      {
        __clock_label: { value: "2026-10" },
        organization_name: { value: "Org A" },
        mature_hires: { value: 100 },
        attrition_90d_rate: { value: 0.12 },
      },
      {
        __clock_label: { value: "2026-11" },
        organization_name: { value: "Org A" },
        mature_hires: { value: 110 },
        attrition_90d_rate: { value: 0.1 },
      },
    ],
  });
  const compiled = compileCrystalChart(payload);
  assert.ok(compiled);
  assert.equal(compiled.activeMeasureKey, "attrition_90d_rate");
  assert.equal(compileCrystalChart(payload, "mature_hires")?.activeMeasureKey, "mature_hires");
});
