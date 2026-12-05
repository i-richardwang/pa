import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assembleSemanticPackage,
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
