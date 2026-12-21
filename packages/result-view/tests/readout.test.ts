import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCartesianChart } from "../src/chart_config.ts";
import { formatMeasureValue, formatMeasureDelta } from "../src/compiler/format.ts";
import { readoutModel } from "../src/compiler/readout.ts";

test("库存与流量保留小数，比率、百分点和相对变化采用统一符号", () => {
  for (const quantity of ["stock", "flow"] as const) {
    assert.equal(formatMeasureValue(1065.17, { quantity }), "1,065.17");
    assert.equal(formatMeasureValue(-1065, { quantity }), "−1,065");
  }
  assert.equal(formatMeasureValue(0.123, { quantity: "rate" }), "12.3%");
  assert.deepEqual(formatMeasureDelta({ quantity: "rate", diff: -0.008, pct_change: null }), {
    diff: "−0.8 pp",
    change: null,
  });
  assert.equal(
    formatMeasureDelta({ quantity: "rate", diff: 0.012, pct_change: 0.046 }).diff,
    "+1.2 pp",
  );
});

test("读数区分缺失、保护与未满期，并仅允许真实取值下钻", () => {
  const chart = buildCartesianChart({
    form: "line",
    categories: ["A", "B", "C"],
    censored: ["C"],
    rows: [{ n: 1065.17 }, { n: null }, { n: 900 }],
    sourceRows: [{ row: 7 }, { row: 1 }, { row: 2 }],
    series: [
      {
        name: "人数",
        column: "count",
        key: "n",
        axis: 0,
        quantity: "stock",
        suppressed: [false, false, true],
      },
    ],
  });
  const row = readoutModel(chart, 0).rows[0]!;
  assert.equal(row.value, "1,065.17");
  assert.deepEqual(row.point, { row: 7, column: "count" });
  assert.equal(readoutModel(chart, 1).rows[0]?.value, "—");
  assert.equal(readoutModel(chart, 1).rows[0]?.point, undefined);
  assert.match(readoutModel(chart, 2).header, /未满期/);
  assert.equal(readoutModel(chart, 2).rows[0]?.value, "已隐藏");
  assert.equal(readoutModel(chart, 2).rows[0]?.point, undefined);
});
