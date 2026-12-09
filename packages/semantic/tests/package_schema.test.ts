import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleSemanticPackage, dependencies, type PackageFiles } from "../src/index.ts";
import { calendar, count, dataset, files, manifest, measure } from "./package_fixture.ts";

const assemble = (changes: Partial<PackageFiles> = {}) =>
  assembleSemanticPackage({ ...files, ...changes });

test("strict declarations reject unknown fields and unresolved member references", () => {
  assert.equal(assemble().metrics.size, 1);
  assert.throws(() => assemble({ manifest: { ...manifest, extra: true } }), /extra/);
  assert.throws(() => assemble({ metrics: [{ ...count, sql: "unknown" }] }));
  assert.throws(
    () => assemble({ metrics: [{ ...count, dataset: "missing" }] }),
    /unknown reference missing/,
  );
  assert.throws(() => assemble({ metrics: [count, count] }), /Duplicate metric: count/);
  assert.throws(
    () =>
      assemble({
        policies: {
          ...files.policies,
          sensitive_domains: [{ id: "restricted", title: "限制", domains: ["absent"] }],
        },
      }),
    /unknown reference absent/,
  );
});

test("the time bucket column is reserved for both dimension and metric identifiers", () => {
  const dimension = { ...dataset.dimensions[0], id: "bucket_idx" };
  assert.throws(
    () => assemble({ datasets: [{ ...dataset, dimensions: [...dataset.dimensions, dimension] }] }),
    /bucket_idx is reserved/,
  );
  assert.throws(
    () => assemble({ metrics: [{ ...count, id: "bucket_idx" }] }),
    /bucket_idx is reserved/,
  );
});

test("dataset parquet declarations are confined to a file in the publication directory", () => {
  for (const parquet of [
    "../outside.parquet",
    "/outside.parquet",
    "sub/file.parquet",
    "sub\\file.parquet",
    "events.csv",
  ]) {
    assert.throws(() => assemble({ datasets: [{ ...dataset, parquet }] }), /parquet/);
  }
});

test("record projection binds counts to the record set and distinct counts to its entity column", () => {
  assert.equal(
    assemble({ metrics: [{ ...count, agg: { op: "count_distinct", column: "employee_id" } }] })
      .metrics.size,
    1,
  );
  for (const op of ["sum", "avg", "min", "max"]) {
    assert.throws(
      () => assemble({ metrics: [{ ...count, agg: { op, column: "grade" } }] }),
      /仅计数指标/,
    );
  }
  assert.throws(
    () => assemble({ metrics: [{ ...count, agg: { op: "count_distinct", column: "region" } }] }),
    /相同实体键/,
  );
  assert.throws(
    () => assemble({ metrics: [{ ...count, drilldown: { record_set: "missing" } }] }),
    /Unknown record set/,
  );
});

test("template inheritance resolves hierarchy levels and preserves typed ordering and filterability", () => {
  const { dimensions, hierarchies, ...rest } = dataset;
  const inherited = assemble({
    templates: [{ id: "base", dimensions, hierarchies }],
    datasets: [{ ...rest, extends: "base" }],
  });
  assert.deepEqual(inherited.datasets.get(dataset.id)?.hierarchies, hierarchies);
  assert.deepEqual(inherited.dimensions.get("grade")?.value_order, [3, 2, 1]);
  assert.equal(inherited.dimensions.get("grade")?.numeric_filterable, true);
  for (const levels of [["region", "missing"], ["city", "city"], []]) {
    assert.throws(() =>
      assemble({ datasets: [{ ...dataset, hierarchies: [{ id: "geo", levels }] }] }),
    );
  }
  const withGrade = (changes: object) =>
    assemble({
      datasets: [
        {
          ...dataset,
          dimensions: dimensions.map((d) => (d.id === "grade" ? { ...d, ...changes } : d)),
        },
      ],
    });
  assert.throws(() => withGrade({ type: "string", value_order: undefined }), /Numeric filter/);
  for (const value_order of [[], [1, 1], ["1", 2]])
    assert.throws(() => withGrade({ value_order }), /value_order/);
});

test("shared dimensions must agree on business ordering and numeric filters across datasets", () => {
  for (const change of [{ value_order: [1, 2, 3] }, { numeric_filterable: false }]) {
    const other = {
      ...dataset,
      id: "other",
      record_set: undefined,
      dimensions: dataset.dimensions.map((d) => (d.id === "grade" ? { ...d, ...change } : d)),
    };
    assert.throws(() => assemble({ datasets: [dataset, other] }), /Conflicting dimension grade/);
  }
});

test("availability_guard requires both dependencies but inherits the value's time basis and drilldown", () => {
  const stock = { ...count, time_contract: { window: "selected", aggregation: "last" } };
  const support = { ...count, id: "available", drilldown: undefined };
  const formula = {
    op: "availability_guard",
    value: { metric: "count" },
    availability: { metric: "available" },
  };
  const guarded = {
    ...measure,
    id: "guarded",
    formula,
    drilldown: { from: "value" },
    time_contract: { window: "selected", aggregation: "recompute" },
  };
  const assembled = assemble({ metrics: [stock, support, guarded] });
  assert.deepEqual(dependencies(assembled.metrics.get("guarded")!), ["count", "available"]);
  assert.equal(assembled.valueBases.get("guarded"), "bucket_end");
  assert.throws(() => assemble({ metrics: [stock, guarded] }), /unknown reference available/);
  assert.throws(
    () => assemble({ metrics: [stock, support, { ...guarded, drilldown: { from: "available" } }] }),
    /Invalid drilldown source/,
  );
});

test("template, clock, formula and support cycles are rejected at assembly", () => {
  assert.throws(
    () =>
      assemble({
        templates: [
          { id: "a", extends: "b" },
          { id: "b", extends: "a" },
        ],
      }),
    /Template cycle/,
  );
  assert.throws(
    () =>
      assemble({
        manifest: {
          ...manifest,
          time_sources: [
            { ...calendar, reference_source: "plan" },
            { ...calendar, id: "plan", anchor_dataset: "plan", reference_source: calendar.id },
          ],
        },
        datasets: [dataset, { ...dataset, id: "plan", time_source: "plan", record_set: undefined }],
      }),
    /Time source cycle/,
  );
  assert.throws(
    () =>
      assemble({
        metrics: [
          {
            ...measure,
            formula: {
              op: "availability_guard",
              value: { metric: "source" },
              availability: { metric: "count" },
            },
          },
          { ...count, id: "source" },
        ],
      }),
    /Metric dependency cycle/,
  );
  assert.throws(
    () =>
      assemble({
        metrics: [
          {
            ...count,
            guards: [{ kind: "minimum_support", support_metric: "count", threshold: 2 }],
          },
        ],
      }),
    /Metric dependency cycle/,
  );
});

test("formulas cannot combine a calendar metric and a metric on an observation axis", () => {
  const ds = { ...dataset, id: "releases", time_source: "waves", record_set: undefined };
  const source = {
    ...calendar,
    id: "waves",
    anchor_dataset: ds.id,
    kind: "observation",
    observation: { id_dimension: "city", date_dimension: "grade" },
  };
  const observation = {
    ...count,
    id: "responses",
    domain: "survey",
    dataset: ds.id,
    drilldown: undefined,
  };
  const mixed = {
    ...measure,
    id: "mixed",
    formula: { op: "add", left: { metric: count.id }, right: { metric: observation.id } },
  };
  const changes = {
    manifest: {
      ...manifest,
      time_sources: [calendar, source],
      domains: [
        ...manifest.domains,
        { ...manifest.domains[0], id: "survey", time_source: source.id },
      ],
    },
    datasets: [dataset, ds],
  };
  assert.doesNotThrow(() => assemble({ ...changes, metrics: [count, observation] }));
  assert.throws(
    () => assemble({ ...changes, metrics: [count, observation, mixed] }),
    /Inconsistent time axes: mixed/,
  );
});

test("catalog dimensions normalize public notes and reject inconsistent dimension kinds", () => {
  const dims = dataset.dimensions.map((d) => ({
    ...d,
    ...(d.id === "city" && {
      dimension_kind: "overlapping",
      user_note: true,
      description: "  服务城市  ",
    }),
    ...(d.id === "region" && { user_note: false }),
    ...(d.id === "grade" && { user_note: "  职级口径  " }),
  }));
  const custom = { ...dataset, dimensions: dims };
  const catalog = assembleSemanticPackage({ ...files, datasets: [custom] });
  assert.equal(catalog.dimensions.get("city")?.user_note, "服务城市");
  assert.equal(catalog.dimensions.get("region")?.user_note, undefined);
  assert.equal(catalog.dimensions.get("grade")?.user_note, "职级口径");
  assert.equal(
    catalog.datasets.get(dataset.id)?.dimensions.find((d) => d.id === "city")?.user_note,
    "服务城市",
  );
  assert.equal(catalog.dimensions.get("city")?.dimension_kind, "overlapping");
  assert.throws(
    () =>
      assembleSemanticPackage({
        ...files,
        datasets: [dataset, { ...custom, id: "other", record_set: undefined }],
      }),
    /Conflicting dimension city/,
  );
});
