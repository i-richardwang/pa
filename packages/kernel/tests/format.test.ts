import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatContribution,
  formatExactValue,
  formatMeasureDelta,
  formatMeasureValue,
  formatTick,
  measureName,
  measureTitle,
  rawMeasureTitle,
  sharedDecimals,
} from "../src/protocol/format.ts";

test("显示倍率只作用于读数，各处共用同一基本单位", () => {
  const column = {
    title: "金额",
    quantity: "flow",
    value_unit: { symbol: "元", scale: "万" },
  } as const;
  assert.equal(measureTitle(column), "金额（万元）");
  assert.equal(rawMeasureTitle(column), "金额（元）");
  const legacy = { title: "金额（万元）", value_unit: { symbol: "万元" } };
  assert.equal(measureTitle(legacy), legacy.title);
  assert.equal(rawMeasureTitle(legacy), legacy.title);
  const scaled = { ...column, title: "金额（万元）" };
  assert.equal(rawMeasureTitle(scaled), "金额（元）");
  const unscaled = { ...column, title: "金额（元）" };
  assert.equal(measureTitle(unscaled), "金额（万元）");
  assert.equal(rawMeasureTitle(unscaled), unscaled.title);
  assert.equal(measureName({ ...column, title: "金额（含税）" }), "金额（含税）");
  const scoped = { ...legacy, title: `${measureName(legacy)}（本月）` };
  assert.equal(measureTitle(scoped), "金额（本月）（万元）");
  assert.equal(rawMeasureTitle(scoped), "金额（本月）（万元）");
  const digits = sharedDecimals([30000, 31500, null], column);
  assert.equal(digits, 2);
  assert.equal(formatMeasureValue(30000, column, digits), "3.00");
  assert.equal(formatMeasureValue(null, column), "—");
  assert.equal(formatTick(35000, column), "3.5");
  assert.equal(formatExactValue(31500, column, 2), "31,500.00");
  assert.equal(formatContribution(-5000, column).text, "−0.5");
  assert.equal(formatMeasureDelta({ ...column, diff: 1500, pct_change: 0.05 }).diff, "+0.15");
  assert.equal(formatMeasureValue(250000000, { value_unit: { symbol: "件", scale: "亿" } }), "2.5");
});

test("整列的小数位跟随换算后实际显示的舍入结果", () => {
  const column = { value_unit: { symbol: "元", scale: "万" } } as const;
  const values = [10050, -10050, 20000];
  const digits = sharedDecimals(values, column);
  assert.deepEqual(
    values.map((value) => formatMeasureValue(value, column, digits)),
    ["1.01", "−1.01", "2.00"],
  );
  assert.equal(sharedDecimals([10049, 20000], column), 0);
  assert.equal(sharedDecimals([10950, 20000], column), 1);
});

test("比值可按人均单位或百分比读取，显式单位优先", () => {
  const average = { title: "人均产量", quantity: "rate", value_unit: { symbol: "件/人" } } as const;
  assert.equal(formatMeasureValue(9000, average), "9,000");
  assert.equal(formatMeasureDelta({ ...average, diff: 1250, pct_change: 0.2 }).diff, "+1,250");
  assert.equal(formatContribution(0.5, average).text, "+0.5");
  for (const column of [{ value_unit: "percent" }, { quantity: "rate" }] as const) {
    assert.equal(formatMeasureValue(0.8, column), "80.0%");
    assert.deepEqual(formatMeasureDelta({ ...column, diff: 0.05, pct_change: 0.2 }), {
      diff: "+5.0 个百分点",
      sign: 1,
      change: null,
    });
  }
});
