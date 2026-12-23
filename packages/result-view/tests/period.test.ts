import assert from "node:assert/strict";
import { test } from "node:test";
import { axisPeriods, periodsInText, periodText, spanText } from "../src/compiler/period.ts";

test("时点按写法写成人话，认不出的原样保留", () => {
  assert.equal(periodText("2026-11"), "2026年11月");
  assert.equal(periodText("2026-03-05"), "2026年3月5日");
  assert.equal(periodText("2026-Q4"), "2026年 Q4");
  assert.equal(periodText("2026"), "2026年");
  assert.equal(periodText("2026-06..2026-11"), "2026年6月 – 11月");
  for (const other of ["对照", "2026-13", "华东大区", "", "a..b", "2026-01..2026-02..2026-03"])
    assert.equal(periodText(other), other);
});

test("句子里的时点写成人话，编号与更长的数字不动", () => {
  assert.equal(
    periodsInText("观察时点 2026-06 至 2026-11 · 对照 2025-Q4"),
    "观察时点 2026年6月 至 2026年11月 · 对照 2025年 Q4",
  );
  for (const other of ["编号 12026-11", "2026-11-", "pkg_2026_11"])
    assert.equal(periodsInText(other), other);
});

test("区间两端同年只写一次年份；年度区间两端都写", () => {
  assert.equal(spanText("2026-01", "2026-11"), "2026年1月 – 11月");
  assert.equal(spanText("2025-11", "2026-01"), "2025年11月 – 2026年1月");
  assert.equal(spanText("2024", "2026"), "2024年 – 2026年");
  assert.equal(spanText("起", "止"), "起 – 止");
});

test("横轴上年份由首个画出的时点写出，换年时再写一次", () => {
  const points = ["2025-11", "2025-12", "2026-01", "2026-02"];
  assert.deepEqual(
    axisPeriods(points, () => true),
    ["2025年11月", "12月", "2026年1月", "2月"],
  );
  // The first clock is not drawn, so the year is left to the next one that is.
  assert.equal(axisPeriods(points, (i) => i % 2 === 1)[1], "2025年12月");
  assert.equal(axisPeriods(points, (i) => i % 2 === 1)[3], "2026年2月");
});
