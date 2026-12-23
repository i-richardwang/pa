import { formatMeasureDelta } from "../src/compiler/format.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ClockSpec, CrystalBoxPayload, QueryComparisonDelta } from "@pa/kernel/protocol";
import {
  clockSummary,
  lastClockPoint,
  parseClockText,
  parseParamText,
  anchorMonth,
  shiftMonth,
  trailingMonths,
  yearToDate,
} from "../src/compiler/crystal_live.ts";

const view = (clock: CrystalBoxPayload["clock"], clock_points: string[]) =>
  ({ clock, meta: { clock_points } }) as Pick<CrystalBoxPayload, "clock" | "meta">;

test("单点与最新时点按最后观察月展开为近 N 月区间，跨年正确进位", () => {
  assert.equal(shiftMonth("2026-03", -5), "2025-10");
  assert.equal(shiftMonth("2025-12", 1), "2026-01");
  assert.deepEqual(trailingMonths("2026-11", 6), {
    kind: "range",
    from: "2026-06",
    to: "2026-11",
    grain: "month",
  });
  assert.deepEqual(trailingMonths("2026-03", 12), {
    kind: "range",
    from: "2025-04",
    to: "2026-03",
    grain: "month",
  });
  assert.equal(anchorMonth(view({ kind: "point", at: "2026-11" }, ["2026-11"])), "2026-11");
  assert.equal(anchorMonth(view({ kind: "latest" }, ["2026-10-31"])), "2026-10");
  assert.equal(anchorMonth(view({ kind: "point", at: "2026-11" }, [])), "2026-11");
  assert.equal(anchorMonth(view({ kind: "latest" }, [])), undefined);
  assert.equal(
    anchorMonth(view({ kind: "range", from: "2026-01", to: "2026-03", grain: "month" }, [])),
    "2026-03",
  );
  assert.deepEqual(yearToDate("2026-11"), {
    kind: "range",
    from: "2026-01",
    to: "2026-11",
    grain: "month",
  });
});

test("区间与序列折回最后一个已解析时点", () => {
  const range = view({ kind: "range", from: "2026-06", to: "2026-11", grain: "month" }, [
    "2026-06",
    "2026-11",
  ]);
  assert.equal(lastClockPoint(range), "2026-11");
  assert.equal(
    lastClockPoint(view({ kind: "series", points: ["2026-01", "2026-02"] }, [])),
    "2026-02",
  );
});

test("观察时点写成人话：同年只写一次年份；粒度与端点写法不同时才说明", () => {
  const range = (from: string, to: string, grain: "week" | "month" | "quarter" | "year") =>
    clockSummary({ kind: "range", from, to, grain }, []);
  assert.equal(range("2026-06", "2026-11", "month"), "2026年6月 – 11月");
  assert.equal(range("2025-12", "2026-02", "month"), "2025年12月 – 2026年2月");
  assert.equal(range("2025-Q3", "2026-Q4", "quarter"), "2025年 Q3 – 2026年 Q4");
  assert.equal(range("2026-01", "2026-12", "quarter"), "2026年1月 – 12月 · 按季");
  assert.equal(range("2026-10-04", "2026-10-25", "week"), "2026年10月4日 – 10月25日 · 按周");
  assert.equal(range("2026-10-04", "2026-11-25", "month"), "2026年10月4日 – 11月25日 · 按月");

  assert.equal(clockSummary({ kind: "point", at: "2026-11" }, []), "2026年11月");
  assert.equal(clockSummary({ kind: "latest" }, ["2026-11"]), "最新 2026年11月");
  assert.equal(clockSummary({ kind: "latest" }, []), "最新一期");

  const series = (...points: string[]) => clockSummary({ kind: "series", points }, []);
  assert.equal(series("2026-09", "2026-10", "2026-11"), "2026年9月 – 11月");
  assert.equal(series("2025-11", "2026-11"), "2025年11月、2026年11月");
  assert.equal(
    series("2025-05", "2025-08", "2025-11", "2026-02"),
    "2025年5月 – 2026年2月，共 4 期",
  );
});

test("观察时点与参数输入先修剪再校验，非法输入返回中文提示而不提交", () => {
  assert.deepEqual(parseClockText(" 2026-11 "), {
    ok: true,
    value: { kind: "point", at: "2026-11" },
  });
  assert.deepEqual(parseClockText("2026-06 至 2026-11"), {
    ok: true,
    value: { kind: "range", from: "2026-06", to: "2026-11", grain: "month" },
  });
  assert.deepEqual(parseClockText("2026-10-04..2026-10-25").ok, true);
  assert.deepEqual(parseClockText("最新"), { ok: true, value: { kind: "latest" } });
  for (const bad of ["", "   ", "2026-13", "2026-11..2026-06", "next week"])
    assert.equal(parseClockText(bad).ok, false, bad);
  assert.deepEqual(parseClockText("2026-11 至 2026-06"), { ok: false, hint: "起点不能晚于终点" });
  assert.deepEqual(parseClockText(" "), { ok: false, hint: "请输入观察时点" });

  const def = (type: "year" | "boolean" | "number_list" | "string" | "dimensions") => ({
    name: "p",
    type,
    title: "参数",
  });
  assert.deepEqual(parseParamText(def("year"), " 2025 "), { ok: true, value: 2025 });
  assert.equal(parseParamText(def("year"), "25").ok, false);
  assert.deepEqual(parseParamText(def("boolean"), "否"), { ok: true, value: false });
  assert.deepEqual(parseParamText(def("number_list"), "1，2、3"), { ok: true, value: [1, 2, 3] });
  assert.equal(parseParamText(def("number_list"), "1,x").ok, false);
  assert.deepEqual(parseParamText(def("string"), "  P6 "), { ok: true, value: "P6" });
  assert.deepEqual(parseParamText(def("string"), "  "), { ok: false, hint: "请输入参数" });
  assert.deepEqual(parseParamText(def("dimensions"), ""), { ok: true, value: [] });
  assert.deepEqual(parseParamText(def("dimensions"), "整体"), { ok: true, value: [] });
  assert.deepEqual(
    parseParamText(def("dimensions"), "organization_name，job_level_band, organization_name"),
    {
      ok: true,
      value: ["organization_name", "job_level_band"],
    },
  );
  assert.equal(parseParamText(def("dimensions"), "Bad-Col").ok, false);
});

test("区间按端点的写法定粒度；季度与年度区间原样往返，端点写法不一时不提交", () => {
  const ranges = [
    { from: "2025-Q3", to: "2026-Q4", grain: "quarter" },
    { from: "2024", to: "2026", grain: "year" },
    { from: "2026-06", to: "2026-11", grain: "month" },
    { from: "2026-10-04", to: "2026-10-25", grain: "week" },
    { from: "2026-01", to: "2026-12", grain: "quarter" },
  ] as const;
  for (const range of ranges) {
    const clock: ClockSpec = { kind: "range", ...range };
    assert.deepEqual(parseClockText(`${range.from}..${range.to}`, clock), {
      ok: true,
      value: clock,
    });
  }
  for (const range of ranges.slice(0, 4))
    assert.deepEqual(parseClockText(`${range.from} 至 ${range.to}`), {
      ok: true,
      value: { kind: "range", ...range },
    });
  // Moving an end of a range keeps the grain it is read at.
  assert.deepEqual(parseClockText("2026-04..2026-12", { kind: "range", ...ranges[4] }), {
    ok: true,
    value: { kind: "range", from: "2026-04", to: "2026-12", grain: "quarter" },
  });
  assert.deepEqual(parseClockText("2026-Q4..2025-Q3"), { ok: false, hint: "起点不能晚于终点" });
  for (const mixed of ["2025..2026-06", "2026-Q1..2026-06", "2026-Q5..2026-Q6", "2024..2025..2026"])
    assert.equal(parseClockText(mixed).ok, false, mixed);
});

test("日期参数须是真实存在的日期", () => {
  const def = { name: "d", type: "date", title: "截止日" } as const;
  assert.deepEqual(parseParamText(def, " 2026-02-28 "), { ok: true, value: "2026-02-28" });
  for (const bad of ["2026-02-30", "2026-13-01", "2026-2-8", "2026-11"])
    assert.equal(parseParamText(def, bad).ok, false, bad);
});

test("差值对比率只用百分点，其余指标沿用原单位并附带相对变化", () => {
  const entry = (patch: Partial<QueryComparisonDelta>): QueryComparisonDelta => ({
    key_values: {},
    measure_key: "m",
    measure_title: "m",
    reference_value: 0,
    current_value: 0,
    diff: 0,
    pct_change: null,
    ...patch,
  });
  assert.deepEqual(
    formatMeasureDelta(entry({ quantity: "rate", diff: -0.0188, pct_change: -0.199 })),
    {
      diff: "−1.9 pp",
      sign: -1,
      change: null,
    },
  );
  assert.deepEqual(formatMeasureDelta(entry({ diff: 1642.25, pct_change: 0.5 })), {
    diff: "+1,642.25",
    sign: 1,
    change: "+50.0%",
  });
  assert.deepEqual(formatMeasureDelta(entry({ diff: -166, pct_change: null })), {
    diff: "−166",
    sign: -1,
    change: null,
  });
});
