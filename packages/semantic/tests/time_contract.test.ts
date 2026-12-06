import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assembleSemanticPackage,
  allowedGrainsForTime,
  parseTimeParam,
  serializeTimeParam,
  timeCompareOf,
  timeGrainOf,
  withCalendarGrain,
  withTimeCompare,
  computeComparisonDelta,
  expandTimeBuckets,
  nextMonth,
  publicationManifest,
  resolveTimeReferences,
  resolveTimeSpec,
  timeContext,
  timeSpec,
  yearMonth,
  type TimeSpec,
} from "../src/index.ts";
import { calendar, dataset, files, manifest } from "./package_fixture.ts";

const anchor = { as_of_month: "2025-02" };

test("calendar months have four-digit years and a valid two-digit month", () => {
  for (const month of ["1000-01", "2024-02", "9999-12"])
    assert.equal(yearMonth.parse(month), month);
  for (const month of ["0999-12", "2024-00", "2024-13", "2024-2", "2024-02-01", "10000-01"])
    assert.equal(yearMonth.safeParse(month).success, false, month);
  assert.equal(nextMonth("2024-12"), "2025-01");
  assert.equal(nextMonth("9999-12"), "10000-01");
  assert.throws(() => nextMonth("2024-13"));
  assert.throws(() =>
    resolveTimeSpec({ kind: "month", month: "1000-01", compare: "previous_period" }, anchor),
  );
  assert.throws(() => expandTimeBuckets({ from: "2025-02", to: "2025-01" }, "total"));
});

test("quarters clip partial buckets at both ends and align comparisons independently", () => {
  const range = { from: "2024-12", to: "2025-04" };
  assert.deepEqual(expandTimeBuckets(range, "quarter"), [
    { from: "2024-12", to: "2024-12" },
    { from: "2025-01", to: "2025-03" },
    { from: "2025-04", to: "2025-04" },
  ]);
  assert.deepEqual(
    resolveTimeSpec({ kind: "ytd", grain: "total", compare: "previous_year" }, anchor),
    {
      kind: "calendar",
      range: { from: "2025-01", to: "2025-02" },
      buckets: [{ from: "2025-01", to: "2025-02" }],
      comparison: [{ from: "2024-01", to: "2024-02" }],
    },
  );
  const quarter = resolveTimeSpec(
    { kind: "quarter", year: 2024, quarter: 1, compare: "previous_period" },
    anchor,
  );
  assert.deepEqual(quarter.comparison, [{ from: "2023-10", to: "2023-12" }]);
  assert.equal(
    timeSpec.safeParse({ kind: "ytd", grain: "total", compare: "previous_period" }).success,
    false,
  );
});

test("observation selections are date-ordered with deterministic same-day ties and explicit comparison", () => {
  const a = { id: "a", date: "2024-02-29" },
    b = { ...a, id: "b" },
    c = { id: "c", date: "2025-02-01" };
  const occurrences = [c, b, a];
  const select = (selection: Extract<TimeSpec, { kind: "observation" }>["selection"]) =>
    resolveTimeSpec({ kind: "observation", selection }, { ...anchor, occurrences });
  for (const [selection, expected] of [
    [{ kind: "latest" }, [c]],
    [{ kind: "last_n", count: 2 }, [b, c]],
    [{ kind: "occurrences", ids: ["c", "a"] }, [a, c]],
    [{ kind: "as_of", date: "2024-02-29" }, [b]],
    [{ kind: "as_of", date: "2024-02-28" }, []],
    [{ kind: "trend", from: a.date, to: b.date }, [a, b]],
  ] satisfies [Parameters<typeof select>[0], typeof occurrences][]) {
    assert.deepEqual(select(selection), {
      kind: "observation",
      occurrences: expected,
      comparison: undefined,
    });
  }
  assert.deepEqual(select({ kind: "occurrence", id: c.id, compare_id: a.id }), {
    kind: "observation",
    occurrences: [c],
    comparison: a,
  });
  assert.deepEqual(occurrences, [c, b, a]);
  assert.throws(() => select({ kind: "occurrence", id: "missing" }), /未知观测期次/);
  assert.throws(() => select({ kind: "occurrences", ids: ["a", "a"] }), /观测期次不能重复/);
  assert.throws(() => select({ kind: "trend", from: c.date, to: a.date }), /起始日期/);
  assert.throws(() => select({ kind: "as_of", date: "2023-02-29" }));
});

test("observation trends enforce the same 120-bucket budget after date selection", () => {
  const occurrences = Array.from({ length: 121 }, (_, i) => ({
    id: String(i),
    date: "2025-01-01",
  }));
  const selection = { kind: "observation", selection: { kind: "trend" } } as const;
  assert.throws(() => resolveTimeSpec(selection, { ...anchor, occurrences }), /120/);
  assert.doesNotThrow(() =>
    resolveTimeSpec(selection, { ...anchor, occurrences: occurrences.slice(1) }),
  );
});

test("file publication coverage permits an empty-but-published month and rejects malformed cutoffs", () => {
  const parse = (metadata: object) =>
    publicationManifest.parse({
      schema_version: 2,
      version: "v1",
      content_fingerprint: "v1",
      files: { "events.parquet": metadata },
    }).files["events.parquet"];
  assert.deepEqual(parse({ rows: 0, available_through: "2025-03" }), {
    rows: 0,
    available_through: "2025-03",
  });
  assert.deepEqual(parse({}), {});
  for (const value of ["2025-00", "2025-3", null])
    assert.throws(() => parse({ available_through: value }));
});

test("reference chains use the terminal clock for actualThrough and retain each source's availableThrough", () => {
  const linked = [
    { id: "plan", ref: "forecast" },
    { id: "forecast", ref: "calendar" },
  ];
  const catalog = assembleSemanticPackage({
    ...files,
    manifest: {
      ...manifest,
      time_sources: [
        calendar,
        ...linked.map(({ id, ref }) => ({
          ...calendar,
          id,
          anchor_dataset: id,
          reference_source: ref,
        })),
      ],
    },
    datasets: [
      dataset,
      ...linked.map(({ id }) => ({ ...dataset, id, time_source: id, record_set: undefined })),
    ],
  });
  const context = timeContext.parse({
    calendar: { actualThrough: "2025-02", availableThrough: "2025-02" },
    forecast: { actualThrough: "2025-06", availableThrough: "2025-06" },
    plan: { actualThrough: "2025-12", availableThrough: "2025-12" },
  });
  const resolved = resolveTimeReferences(catalog, context);
  assert.deepEqual(resolved.plan, { actualThrough: "2025-02", availableThrough: "2025-12" });
  assert.deepEqual(resolved.forecast, { actualThrough: "2025-02", availableThrough: "2025-06" });
  assert.equal(context.plan.actualThrough, "2025-12");
  assert.deepEqual(resolveTimeReferences(catalog, { plan: context.plan }).plan, {
    actualThrough: null,
    availableThrough: "2025-12",
  });
});

test("latest month comparisons resolve relative to each publication's anchor", () => {
  for (const as_of_month of ["2025-02", "2025-03"]) {
    for (const compare of [
      "previous_period",
      "previous_year",
      { kind: "custom", from: "2024-10", to: "2024-12" },
    ] as const) {
      assert.deepEqual(
        resolveTimeSpec({ kind: "latest_month", compare }, { as_of_month }),
        resolveTimeSpec({ kind: "month", month: as_of_month, compare }, { as_of_month }),
      );
    }
  }
});

test("comparison deltas use percentage points for rates and absolute denominators for other values", () => {
  assert.deepEqual(computeComparisonDelta(2, -4, "currency"), { value: 1.5, format: "percent" });
  assert.deepEqual(computeComparisonDelta(1, 0.5, "percent"), {
    value: 0.5,
    format: "percentage_point",
  });
  assert.deepEqual(computeComparisonDelta(1, 0, "percentage_point"), {
    value: 1,
    format: "percentage_point",
  });
  assert.deepEqual(computeComparisonDelta(3, 0, "integer"), { value: null, format: "percent" });
  for (const missing of [null, Number.NaN, Infinity, -Infinity]) {
    assert.deepEqual(computeComparisonDelta(3, missing, "decimal"), {
      value: null,
      format: "percent",
    });
    assert.deepEqual(computeComparisonDelta(missing, 3, "percent"), {
      value: null,
      format: "percentage_point",
    });
  }
});

test("shared time helpers round-trip every window and keep latest-month comparison dynamic", () => {
  const latest = { kind: "latest_month" } as const;
  const compared = withTimeCompare(latest, "previous_period");
  assert.deepEqual(compared, { ...latest, compare: "previous_period" });
  assert.equal(serializeTimeParam(compared), "latest_month|cmp:previous_period");
  assert.equal(timeCompareOf(compared), "previous_period");
  assert.deepEqual(withTimeCompare(compared, undefined), latest);
  assert.deepEqual(withTimeCompare({ kind: "ytd", grain: "total" }, "previous_period"), {
    kind: "ytd",
    grain: "total",
    compare: "previous_year",
  });
  const quarter = { kind: "quarter", year: 2026, quarter: 2 } as const;
  assert.deepEqual(allowedGrainsForTime(quarter), ["total", "month"]);
  assert.equal(timeGrainOf(quarter), "total");
  assert.equal(timeGrainOf(withCalendarGrain(quarter, "month")), "month");
  assert.deepEqual(withCalendarGrain(quarter, "year"), quarter);
  assert.equal(timeGrainOf(null), undefined);
  assert.deepEqual(allowedGrainsForTime(latest), []);
  for (const spec of [
    latest,
    compared,
    withTimeCompare(latest, { kind: "custom", from: "2025-03", to: "2025-03" }),
    { kind: "month", month: "2026-01" },
    quarter,
    { kind: "year", year: 2026, grain: "quarter" },
    { kind: "ytd", grain: "month", compare: "previous_year" },
    { kind: "trailing", grain: "year", unit: "quarter", count: 4 },
    { kind: "range", grain: "total", from: "2026-01", to: "2026-03" },
    { kind: "observation", selection: { kind: "latest" } },
    { kind: "observation", selection: { kind: "last_n", count: 3 } },
    { kind: "observation", selection: { kind: "occurrence", id: "A~1", compare_id: "B:,|%" } },
    { kind: "observation", selection: { kind: "occurrences", ids: ["A,B", "春"] } },
    { kind: "observation", selection: { kind: "as_of", date: "2026-03-01" } },
    { kind: "observation", selection: { kind: "trend", to: "2026-03-01" } },
  ] satisfies TimeSpec[]) {
    assert.deepEqual(parseTimeParam(serializeTimeParam(spec)), spec);
  }
  assert.equal(parseTimeParam("none"), null);
  for (const value of [
    undefined,
    "",
    "latest_month|cmp:",
    "latest_month|cmp:custom:2025-01..2025-00",
    "obs:occurrence:%",
  ]) {
    assert.equal(parseTimeParam(value), undefined);
  }
});
