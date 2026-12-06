import { cp, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";
import { migratePackage } from "../src/cli/package_migration.ts";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { loadSemanticPackage } from "../src/engine/package_loader.ts";
import { cube } from "../src/cli/v1_contract.ts";
import { convertMeasure } from "../src/cli/v1_members.ts";
import { metricSchema, validateQueryFeasibility } from "@pa/semantic";

test("v1 migration preserves distinct counts, numeric predicates, rolling windows and privacy metadata", () => {
  const sample = cube.parse({
    name: "fixture",
    title: "Fact",
    description: "Fictional fact",
    measures: [
      {
        name: "eligible",
        type: "count_distinct",
        sql: "{CUBE}.entity_id",
        title: "Eligible",
        description: "Distinct eligible entities.",
        filters: [
          { sql: "{CUBE}.score BETWEEN 10 AND 20" },
          { sql: "{CUBE}.weight >= 1" },
          { sql: "{CUBE}.category IS NOT NULL" },
          { sql: "{CUBE}.category <> 'unknown'" },
        ],
        rolling_window: { trailing: "12 months", offset: "end" },
        meta: {
          metric_domain_id: "metric_domain:sample",
          time_contract: { aggregation: "sum", window: "selected" },
          decimals: 0,
          sensitivity: "restricted",
          incompatible_dimensions: [{ member: "category", reason: "Use the overall population." }],
          result_guards: [{ kind: "minimum_support", support_measure: "support", threshold: 5 }],
        },
      },
    ],
  });
  const m = metricSchema.parse(convertMeasure(sample.measures[0], "fixture", true));
  assert.ok("agg" in m);
  assert.deepEqual(m.agg, {
    op: "count_distinct",
    column: "entity_id",
    where: [
      { column: "score", op: "between", value: [10, 20] },
      { column: "weight", op: "gte", value: 1 },
      { column: "category", op: "is_not_null" },
      {
        and: [
          { column: "category", op: "is_not_null" },
          { column: "category", op: "none_of", value: ["unknown"] },
        ],
      },
    ],
  });
  assert.deepEqual(m.time_contract.window, { rolling_months: 12 });
  assert.equal(m.decimals, 0);
  assert.equal(m.sensitivity, "restricted");
  assert.equal(m.guards?.[0].support_metric, "support");
  assert.equal(m.incompatible_dimensions?.[0].dimension, "category");
});

test("v1 migration converts bounded CASE WHEN averages and ratio/net-difference formulas", () => {
  const sample = cube.parse({
    name: "fixture",
    title: "Fact",
    description: "Fictional fact",
    dimensions: [
      {
        name: "level_node",
        title: "Level Node",
        description: "Hierarchy node.",
        type: "string",
        meta: { dimension_group: "org", user_note: true },
      },
    ],
    measures: [
      {
        name: "avg_valid_age",
        type: "avg",
        sql: "CASE WHEN age BETWEEN 16 AND 80 THEN age END",
        title: "Average Valid Age",
        description: "Bounded average.",
        meta: {
          metric_domain_id: "metric_domain:sample",
          time_contract: { aggregation: "last", window: "selected" },
        },
      },
      {
        name: "net_score_rate",
        type: "number",
        format: "percent",
        sql: "1.0 * ({promoters} - {detractors}) / nullif({respondents}, 0)",
        title: "Net Score Rate",
        description: "Promoters minus detractors over respondents.",
        meta: {
          metric_domain_id: "metric_domain:sample",
          decimals: 0,
          time_contract: { aggregation: "last", window: "selected" },
        },
      },
    ],
  });
  const avgMetric = metricSchema.parse(convertMeasure(sample.measures[0], "fixture", true));
  assert.ok("agg" in avgMetric);
  assert.deepEqual(avgMetric.agg, {
    op: "avg",
    column: "age",
    where: [{ column: "age", op: "between", value: [16, 80] }],
  });
  const rateMetric = metricSchema.parse(convertMeasure(sample.measures[1], "fixture", true));
  assert.ok("formula" in rateMetric);
  assert.deepEqual(rateMetric.formula, {
    op: "ratio",
    left: {
      op: "sub",
      left: { metric: "promoters", missing: "null" },
      right: { metric: "detractors", missing: "null" },
    },
    right: { metric: "respondents", missing: "null" },
  });
});

test("formula migration preserves nulls, explicit zero substitution and positive availability checks", () => {
  const measure = (name: string, sql: string, type = "number") =>
    cube.parse({
      name: "fact",
      title: "Fact",
      description: "Fixture",
      measures: [{ name, type, sql, meta: { internal: true } }],
    }).measures[0];
  const parse = (sql: string) =>
    metricSchema.parse(convertMeasure(measure("answer", sql), "fact", false));
  for (const [sql, expected] of [
    [
      "{a} - coalesce({b}, 0)",
      {
        op: "sub",
        left: { metric: "a", missing: "null" },
        right: { metric: "b", missing: "zero" },
      },
    ],
    [
      "coalesce({a},0) / nullif({b},0)",
      {
        op: "ratio",
        left: { metric: "a", missing: "zero" },
        right: { metric: "b", missing: "null" },
      },
    ],
    [
      "case when coalesce({a}, 0) > 0 then {b} end",
      {
        op: "availability_guard",
        availability: { metric: "a", missing: "zero" },
        value: { metric: "b", missing: "null" },
      },
    ],
    [
      "case when {a} > 0 then coalesce({b},0) end",
      {
        op: "availability_guard",
        availability: { metric: "a", missing: "null" },
        value: { metric: "b", missing: "zero" },
      },
    ],
  ] as const) {
    const metric = parse(sql);
    assert.ok("formula" in metric);
    assert.deepEqual(metric.formula, expected);
  }
  assert.throws(() => parse("case when {a} = 1 then {b} end"), /Review/);
  const guarded = measure("answer", "case when {present} = 1 then {n} end");
  const present = measure("present", "flag", "max");
  const flag = measure("flag", "flag", "boolean");
  assert.ok(
    "formula" in convertMeasure(guarded, "fact", false, new Map([["present", present]]), [flag]),
  );
  assert.throws(
    () =>
      convertMeasure(
        guarded,
        "fact",
        false,
        new Map([["present", { ...present, type: "count" }]]),
        [flag],
      ),
    /indicator/,
  );
  const filters = [{ sql: "weight > 1" }],
    m = measure("answer", "{n}/nullif({months},0)");
  assert.throws(
    () => convertMeasure({ ...m, filters }, "fact", false),
    /Review filtered formula measure/,
  );
  const n = measure("n", "*", "count"),
    months = measure("months", "period_month", "count_distinct");
  for (const [num, den] of [
    [n, { ...months, filters }],
    [{ ...n, rolling_window: { trailing: "2 months" } }, months],
    [{ ...n, filters }, months],
  ]) {
    const result = convertMeasure(
      m,
      "fact",
      false,
      new Map([
        [n.name, num],
        [months.name, den],
      ]),
    );
    assert.ok("formula" in result);
  }
});
test("boolean filter migration preserves precedence, null exclusion and column comparisons", () => {
  const parse = (sql: string) => {
    const m = cube.parse({
      name: "fact",
      title: "Fact",
      description: "Fixture",
      measures: [{ name: "counted", type: "count", filters: [{ sql }], meta: { internal: true } }],
    }).measures[0];
    const metric = metricSchema.parse(convertMeasure(m, "fact", false));
    assert.ok("agg" in metric);
    return metric.agg.where;
  };
  const exclude = (value: unknown[]) => ({
    and: [
      { column: "code", op: "is_not_null" },
      { column: "code", op: "none_of", value },
    ],
  });
  for (const op of ["!=", "<>"]) assert.deepEqual(parse(`code ${op} 'a'`), [exclude(["a"])]);
  assert.deepEqual(
    parse(
      "{CUBE}.code NOT IN ('a', 'b') OR (flag IS TRUE OR flag IS FALSE) AND stamp <= LAST_DAY({CUBE}.month)",
    ),
    [
      {
        or: [
          exclude(["a", "b"]),
          {
            and: [
              {
                or: [
                  { column: "flag", op: "one_of", value: [true] },
                  { column: "flag", op: "one_of", value: [false] },
                ],
              },
              { column: "stamp", op: "lte_month_end_col", other_column: "month" },
            ],
          },
        ],
      },
    ],
  );
  assert.deepEqual(parse("low < high AND code IN (1,2)"), [
    {
      and: [
        { column: "low", op: "lt_col", other_column: "high" },
        { column: "code", op: "one_of", value: [1, 2] },
      ],
    },
  ]);
  for (const sql of [
    "NOT flag",
    "code LIKE 'a%'",
    "low BETWEEN 1",
    "(flag IS TRUE",
    "flag IS FALSE trailing",
    "code IN (NULL)",
  ])
    assert.throws(() => parse(sql), /Review custom filter SQL/);
});

test("v1 migration requires cutoff storage declarations and validates every snapshot measure", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pa-cutoff-migration-"));
  try {
    const source = join(dir, "source");
    await cp("server/test_fixtures/v1_demo_package", source, { recursive: true });
    const manifestPath = join(source, "semantic_package.yml");
    const manifest = parse(await readFile(manifestPath, "utf8"));
    manifest.formal_metrics = manifest.formal_metrics.filter(
      (m: { name: string }) => m.name !== "monthly_hire_rate",
    );
    await writeFile(manifestPath, stringify(manifest));
    const name = "employee_hire_event_fact";
    const path = join(source, "model/cubes", `${name}.yml`);
    const doc = parse(await readFile(path, "utf8"));
    const fact = doc.cubes[0];
    const [hire] = fact.measures;
    hire.meta.time_contract = { aggregation: "last", window: "year_to_date" };
    const writeCube = () => writeFile(path, stringify(doc));
    async function requiresReview(
      target: string,
      message: RegExp,
      ytdSnapshots?: Iterable<string>,
    ) {
      const destination = join(dir, target);
      await assert.rejects(migratePackage(source, destination, { ytdSnapshots }), message);
      assert.deepEqual(await readdir(destination), ["migration_report.txt"]);
      assert.match(await readFile(join(destination, "migration_report.txt"), "utf8"), message);
    }

    await writeCube();
    await requiresReview("undeclared", /--ytd-snapshot employee_hire_event_fact/);
    await requiresReview("unknown", /Unknown cube for --ytd-snapshot: missing/, ["missing"]);

    const snapshot = join(dir, "snapshot");
    const declaration = new Set([name]);
    const migrated = await migratePackage(source, snapshot, { ytdSnapshots: declaration });
    assert.equal(migrated.datasets.get(name)?.period_mode, "ytd_snapshot");
    assert.equal(migrated.metrics.get("hire_count")?.time_contract.window, "ytd");
    assert.equal(migrated.metrics.get("hire_count")?.time_contract.aggregation, "last");
    assert.equal((await stat(snapshot)).mode & 0o777, 0o755);

    fact.meta = { period_mode: "ytd_snapshot" };
    await writeCube();
    const fromMetadata = await migratePackage(source, join(dir, "metadata"));
    assert.equal(fromMetadata.datasets.get(name)?.period_mode, "ytd_snapshot");
    delete fact.meta;

    fact.measures.push({
      ...hire,
      name: "monthly",
      meta: { ...hire.meta, time_contract: { aggregation: "sum", window: "selected" } },
    });
    await writeCube();
    await requiresReview("mixed", /YTD snapshot requires last \+ ytd.*monthly/, declaration);
    fact.measures[1] = { ...hire, name: "unresolved", type: "custom" };
    await writeCube();
    await requiresReview("unresolved", /unresolved: Review custom aggregation/, declaration);
    fact.measures.pop();

    hire.rolling_window = { trailing: "12 months" };
    await writeCube();
    await requiresReview("rolling", /hire_count.*explicit rolling_window/, declaration);
    hire.meta.time_contract = { aggregation: "sum", window: "selected" };
    await writeCube();
    await requiresReview(
      "monthly_rolling_snapshot",
      /YTD snapshot requires last \+ ytd.*hire_count/,
      declaration,
    );
    const rolling = await migratePackage(source, join(dir, "monthly_rolling"));
    assert.equal(rolling.datasets.get(name)?.period_mode, "monthly");
    assert.deepEqual(rolling.metrics.get("hire_count")?.time_contract.window, {
      rolling_months: 12,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("v1 migration preserves overlapping dimensions and their share-of-total restriction", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pa-dimension-kind-"));
  try {
    const source = join(dir, "source");
    const destination = join(dir, "v2");
    await cp("server/test_fixtures/v1_demo_package", source, { recursive: true });
    const path = join(source, "model/cubes/employee_fact_base.yml");
    const doc = parse(await readFile(path, "utf8"));
    const gender = doc.cubes[0].dimensions.find((d: { name: string }) => d.name === "gender");
    gender.meta = { ...gender.meta, dimension_kind: "overlapping" };
    await writeFile(path, stringify(doc));
    await migratePackage(source, destination);
    const catalog = await loadSemanticPackage(destination);
    assert.equal(catalog.dimensions.get("gender")?.dimension_kind, "overlapping");
    const query = {
      time: { kind: "latest_month" },
      dimensions: ["gender"],
      columns: [{ kind: "metric", key: "n", metric: "active_headcount" }],
    };
    assert.deepEqual(validateQueryFeasibility(catalog, query), []);
    assert.deepEqual(
      validateQueryFeasibility(catalog, {
        ...query,
        columns: [{ ...query.columns[0], kind: "percent_of_total", over_dimension: "gender" }],
      }).map((d) => d.code),
      ["query_calculation_overlapping_dimension"],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
