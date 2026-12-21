import { formatMeasureDelta } from "../src/compiler/format.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueryComparisonDelta, CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  clockValue,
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

test("区间与序列折回最后一个已解析时点，胶囊文案不重复“观察时点”前缀", () => {
  const range = view({ kind: "range", from: "2026-06", to: "2026-11", grain: "month" }, [
    "2026-06",
    "2026-11",
  ]);
  assert.equal(lastClockPoint(range), "2026-11");
  assert.equal(clockValue(range), "2026-06 至 2026-11（按月）");
  assert.equal(
    lastClockPoint(view({ kind: "series", points: ["2026-01", "2026-02"] }, [])),
    "2026-02",
  );
  assert.equal(clockValue(view({ kind: "latest" }, ["2026-11"])), "最新（2026-11）");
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

test("基线差值对比率使用百分点，其余指标沿用原单位并附带相对变化", () => {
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
      change: "−19.9%",
    },
  );
  assert.deepEqual(formatMeasureDelta(entry({ diff: 1642.25, pct_change: 0.5 })), {
    diff: "+1,642.25",
    change: "+50%",
  });
  assert.deepEqual(formatMeasureDelta(entry({ diff: -166, pct_change: null })), {
    diff: "−166",
    change: null,
  });
});
