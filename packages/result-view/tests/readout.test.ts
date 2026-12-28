import { formatMeasureValue, formatMeasureDelta } from "@pa/kernel/protocol";
import assert from "node:assert/strict";
import { test } from "node:test";
import { listedSeries, readoutModel } from "../src/compiler/readout.ts";
import type { ChartModel, ChartSeries } from "../src/components/ViewModels.ts";
import { labelled } from "./_model.ts";

test("库存与流量保留小数，比率、百分点和相对变化采用统一符号", () => {
  for (const quantity of ["stock", "flow"] as const) {
    assert.equal(formatMeasureValue(1065.17, { quantity }), "1,065.17");
    assert.equal(formatMeasureValue(-1065, { quantity }), "−1,065");
  }
  assert.equal(formatMeasureValue(0.123, { quantity: "rate" }), "12.3%");
  assert.deepEqual(formatMeasureDelta({ quantity: "rate", diff: -0.008, pct_change: null }), {
    diff: "−0.8 个百分点",
    sign: -1,
    change: null,
  });
  assert.equal(
    formatMeasureDelta({ quantity: "rate", diff: 0.012, pct_change: 0.046 }).diff,
    "+1.2 个百分点",
  );
});

test("四舍五入为零的数值与差值不带正负号", () => {
  for (const quantity of ["stock", "flow"] as const) {
    assert.equal(formatMeasureValue(-0.001, { quantity }), "0");
    assert.equal(formatMeasureValue(-0, { quantity }), "0");
    assert.equal(formatMeasureValue(-0.006, { quantity }), "−0.01");
    for (const diff of [0.001, -0.001, 0, -0])
      assert.equal(formatMeasureDelta({ quantity, diff, pct_change: null }).diff, "0");
    assert.equal(formatMeasureDelta({ quantity, diff: 0.006, pct_change: null }).diff, "+0.01");
    assert.equal(formatMeasureDelta({ quantity, diff: -3, pct_change: null }).diff, "−3");
  }
  assert.equal(formatMeasureValue(-0.0004, { quantity: "rate" }), "0.0%");
  assert.equal(formatMeasureValue(-0.0006, { quantity: "rate" }), "−0.1%");
  for (const tiny of [0.0004, -0.0004, 0, -0])
    assert.deepEqual(formatMeasureDelta({ quantity: "rate", diff: tiny, pct_change: tiny }), {
      diff: "0.0 个百分点",
      sign: 0,
      change: null,
    });
  assert.deepEqual(formatMeasureDelta({ quantity: "rate", diff: -0.0006, pct_change: 0.0006 }), {
    diff: "−0.1 个百分点",
    sign: -1,
    change: null,
  });
  assert.equal(formatMeasureValue(Number.NaN, { quantity: "stock" }), "—");
  assert.equal(
    formatMeasureDelta({ quantity: "stock", diff: Number.POSITIVE_INFINITY, pct_change: null })
      .diff,
    "—",
  );
});

const reading = (extra: Partial<ChartSeries> = {}): ChartSeries => ({
  name: "人数",
  color: "#3564cf",
  quantity: "stock",
  axis: 0,
  mark: "line",
  values: [1065.17, null, 900],
  ...extra,
});

test("读数区分缺失、保护与未满期，并仅允许真实取值下钻", () => {
  const chart: ChartModel = {
    form: "line",
    layout: "cartesian",
    categories: labelled("A", "B", "C"),
    censored: ["C"],
    axes: [{ title: "人数" }],
    series: [reading({ suppressed: [false, false, true] })],
    records: {
      points: [[{ row: 7, column: "count" }, null, { row: 2, column: "count" }]],
    },
  };
  const row = readoutModel(chart, 0).rows[0]!;
  assert.equal(row.value, "1,065.17");
  assert.deepEqual(row.point, { row: 7, column: "count" });
  assert.equal(readoutModel(chart, 1).rows[0]?.value, "—");
  assert.equal(readoutModel(chart, 1).rows[0]?.point, undefined);
  assert.match(readoutModel(chart, 2).header, /未满观察期/);
  assert.equal(readoutModel(chart, 2).rows[0]?.value, "已隐藏");
  assert.equal(readoutModel(chart, 2).rows[0]?.point, undefined);
});

test("对比读数只列当期系列，并携带对照值、差值、相对变化与方向", () => {
  const delta = (diff: number, reference_value: number) =>
    ({ quantity: "stock", diff, pct_change: diff / reference_value, reference_value }) as never;
  const chart: ChartModel = {
    form: "line",
    layout: "cartesian",
    categories: labelled("A", "B", "C"),
    axes: [{ title: "人数" }],
    comparison: { current: "2026-11", reference: "2025-11" },
    series: [
      reading({
        values: [1100, 900, 500],
        deltas: [delta(100, 1000), delta(-100, 1000), undefined],
      }),
      reading({ name: "2025-11", values: [1000, 1000, null], pair: 0 }),
    ],
  };
  const rows = [0, 1, 2].map((i) => readoutModel(chart, i).rows);
  assert.deepEqual(
    rows.map((r) => r.length),
    [1, 1, 1],
  );
  assert.deepEqual(rows[0]![0]!.compared, {
    reference: "1,000",
    diff: "+100",
    change: "+10.0%",
    sign: 1,
  });
  assert.equal(rows[1]![0]!.compared?.sign, -1);
  assert.equal(rows[1]![0]!.compared?.diff, "−100");
  assert.deepEqual(rows[2]![0]!.compared, { reference: "—", diff: "—", change: null, sign: 0 });
});

test("没有固有次序的分组按最近的取值从高到低列出，缺值的排在最后，下标仍指向原系列", () => {
  const chart: ChartModel = {
    form: "line",
    layout: "cartesian",
    categories: labelled("A", "B", "C"),
    axes: [{ title: "人数" }],
    series: [
      reading({ name: "甲", values: [9, 9, 1] }),
      reading({ name: "乙", values: [null, null, null] }),
      reading({ name: "丙", values: [1, 5, null] }),
      reading({ name: "甲 · 对照", values: [8, 8, 8], pair: 0 }),
    ],
  };
  assert.deepEqual(listedSeries(chart), [0, 1, 2]);
  assert.deepEqual(listedSeries({ ...chart, ranked: true }), [2, 0, 1]);
  assert.deepEqual(
    readoutModel({ ...chart, ranked: true }, 0).rows.map(({ name, series }) => [name, series]),
    [
      ["丙", 2],
      ["甲", 0],
      ["乙", 1],
    ],
  );
});
