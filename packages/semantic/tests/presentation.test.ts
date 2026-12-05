import assert from "node:assert/strict";
import { test } from "node:test";
import {
  availableChartTypes,
  assignChannels,
  buildStructureTitle,
  normalizeVisualPreferences,
  presentationIntent,
  stripVisualPreferences,
  validatePresentationIntent,
  validateVisualPreferences,
  type PresentationIntent,
} from "../src/index.ts";

test("author preferences normalize colors, enforce thresholds and stay outside agent intent", () => {
  const view = {
    type: "table" as const,
    columns: ["time"],
    preferences: { table_shading: { palette: "#AbC123", thresholds: { min: 0, mid: 1, max: 2 } } },
  };
  assert.equal(presentationIntent.safeParse(view).success, false);
  assert.deepEqual(stripVisualPreferences(view), { type: "table", columns: ["time"] });
  assert.equal(validateVisualPreferences(view, view.preferences).table_shading?.palette, "#abc123");
  assert.deepEqual(normalizeVisualPreferences({ series: { b: {}, a: { color: "#787ABC" } } }), {
    series: { a: { color: "#787abc" } },
  });
  for (const thresholds of [
    { min: 1, max: 0 },
    { mid: 1, max: 0 },
    { min: 2, mid: 1 },
  ])
    assert.throws(() =>
      normalizeVisualPreferences({ table_shading: { palette: "magma", thresholds } }),
    );
  for (const type of ["table", "pie", "kpi"] as const)
    assert.throws(() => validateVisualPreferences({ type }, { value_labels: "all" }));
  for (const p of [
    { series: { n: { form: "line" } } },
    { value_labels: "main" },
    { table_shading: { palette: "red_blue" } },
  ])
    assert.throws(() => validateVisualPreferences({ type: "line", groupBy: "category" }, p));
});
test("channel assignment and chart choices agree about scales, grouping and additivity", () => {
  const pool = {
    dimensions: ["region"],
    measures: ["share", "change"],
    scales: { share: "percent", change: "percentage_point" },
    additive: { share: false, change: false },
  };
  assert.deepEqual(assignChannels("bar", pool), { x: "region", y: ["share"], y2: ["change"] });
  assert.deepEqual(availableChartTypes(pool), ["table", "line", "bar"]);
  for (const intent of [
    { type: "bar", y: ["share", "change"] },
    { type: "bar", y: ["share"], y2: ["share"] },
    { type: "pie", y: ["share"] },
    { type: "line", y: ["share"], groupBy: "region", y2: ["change"] },
    { type: "line", stack: true },
  ] satisfies PresentationIntent[])
    assert.throws(() => validatePresentationIntent(intent, pool));
  assert.deepEqual(
    validatePresentationIntent({ type: "table", columns: ["time", "metrics"] }, pool, {
      hasTime: false,
    }),
    { type: "table", columns: ["metrics"] },
  );
  for (const columns of [["unknown"], ["metrics", "metrics"], ["region"]])
    assert.throws(() =>
      validatePresentationIntent({ type: "table", columns }, pool, { includeTotals: true }),
    );
  assert.equal(
    buildStructureTitle({
      columns: [
        { key: "n", title: "人数", role: "measure" },
        { key: "org", title: "组织", role: "dimension" },
      ],
      dimensions: ["org"],
      hasTime: true,
    }),
    "人数 · 按组织 · 月度趋势",
  );
});
