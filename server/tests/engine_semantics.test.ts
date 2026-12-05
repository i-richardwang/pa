import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import {
  link,
  mkdir,
  realpath,
  readFile,
  rename,
  unlink,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { assembleSemanticPackage, recordsPage, type SemanticQuery } from "@pa/semantic";
import { formatValue } from "../../packages/result-view/src/compiler/format.ts";
import { createServices } from "../src/core/services.ts";
import {
  authorizeCatalog,
  buildDatasetRlsSql,
  type Principal,
} from "../src/engine/access_control.ts";
import {
  ForbiddenError,
  LimitExceededError,
  NotFoundError,
  QueryTimeoutError,
  ValidationError,
} from "../src/engine/errors.ts";
import { compileQuery } from "../src/engine/sql_compiler.ts";
import { resolveOrgDirectory } from "../src/engine/org_directory.ts";
import { loadSemanticPackage, verifyDataDirectory } from "../src/engine/package_loader.ts";
import { verifyPublication } from "../src/engine/publication.ts";
import { executeQuery, streamExportCsv } from "../src/engine/query_executor.ts";
import { projectRecords } from "../src/engine/record_projection.ts";
import { createDuckDbEngine, type DuckDbEngine } from "../src/engine/snapshot_manager.ts";
import { migrateDatabase } from "../src/storage/migrator.ts";
import { openSqlite } from "../src/storage/sqlite.ts";

import { withSample } from "./engine_fixture.ts";

const disposable = process.env.PA_DEMO_DATA_DIR
  ? undefined
  : mkdtempSync(join(tmpdir(), "pa-engine-"));
const root = resolve(disposable ?? process.env.PA_DEMO_DATA_DIR!);
const admin: Principal = {
  userId: "test",
  email: "test@example.com",
  name: "Test",
  role: "admin",
  sensitiveScopes: [],
  orgScope: { kind: "all" },
};
const viewer: Principal = { ...admin, role: "viewer" };
const metric = (metric: string, key = metric) => ({ kind: "metric" as const, key, metric });
const latest = { kind: "latest_month" as const };
let engine: DuckDbEngine;
before(async () => {
  if (disposable)
    execFileSync("uv", ["run", "demo/generate_demo_data.py"], {
      env: { ...process.env, PA_SEMANTIC_DATA_DIR: root, PA_DEMO_AS_OF_MONTH: "2026-11" },
    });
  engine = await createDuckDbEngine({ catalog: await loadSemanticPackage("demo"), dataDir: root });
});
after(async () => {
  await engine?.close();
  if (disposable) rmSync(disposable, { recursive: true, force: true });
});
const run = (query: SemanticQuery, p = admin) => executeQuery(engine, p, query);
const truth = (sql: string, params: (string | number)[]) =>
  engine.run(async (conn) => (await conn.runAndReadAll(sql, params)).getRowObjectsJson());
function near(actual: unknown, expected: number) {
  assert.equal(typeof actual, "number");
  assert.ok(Math.abs(Number(actual) - expected) < 1e-9, `${actual} ≠ ${expected}`);
}
function file(id: string) {
  return engine.snapshot.files.get(id)!;
}
function shift(month: string, n: number) {
  const d = new Date(`${month}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}
async function csv(e: DuckDbEngine, p: Principal, q: SemanticQuery) {
  let result = "";
  for await (const part of streamExportCsv(e, p, q)) result += part;
  return result;
}
test("cross-fact ratios, variance and rolling average match independent single-table aggregates", async () => {
  const ids = [
    "monthly_separation_rate",
    "headcount_plan_attainment_rate",
    "headcount_variance",
    "rolling_12m_separation_rate",
  ];
  const query: SemanticQuery = {
    time: latest,
    columns: ids.map((id) => metric(id)),
    dimensions: ["department_id"],
    summary: "grand_total",
  };
  const { rows, summary_rows } = await run(query);
  assert.ok(rows.length > 1);
  assert.equal(summary_rows.length, 1);
  const end = `${engine.snapshot.asOfMonth}-01`,
    start = `${shift(engine.snapshot.asOfMonth, -11)}-01`;
  const stats = await Promise.all(
    [
      ["employee_leave", "count(*)", "count(*)"],
      [
        "workforce_exposure",
        "sum(workforce_exposure)",
        "sum(workforce_exposure)/count(distinct period_month)",
      ],
      ["employee_snapshot", "count(*)", "count(*)"],
      ["headcount_plan", "sum(planned_headcount)", "sum(planned_headcount)"],
    ].map(async ([id, monthly, rolling]) => {
      const current = await truth(
        `SELECT department_id, (${monthly})::DOUBLE AS v FROM read_parquet($1) WHERE period_month=$2 GROUP BY GROUPING SETS ((department_id),())`,
        [file(id), end],
      );
      const prior = await truth(
        `SELECT department_id, (${rolling})::DOUBLE AS v FROM read_parquet($1) WHERE period_month BETWEEN $2 AND $3 GROUP BY GROUPING SETS ((department_id),())`,
        [file(id), start, end],
      );
      return {
        month: new Map(current.map((r) => [r.department_id, Number(r.v)])),
        rolling: new Map(prior.map((r) => [r.department_id, Number(r.v)])),
      };
    }),
  );
  for (const r of [...rows, ...summary_rows]) {
    const k = r.department_id,
      [leave, exposure, headcount, plan] = stats;
    near(r.monthly_separation_rate, (leave.month.get(k) ?? 0) / exposure.month.get(k)!);
    near(r.headcount_plan_attainment_rate, headcount.month.get(k)! / plan.month.get(k)!);
    near(r.headcount_variance, plan.month.get(k)! - headcount.month.get(k)!);
    near(r.rolling_12m_separation_rate, (leave.rolling.get(k) ?? 0) / exposure.rolling.get(k)!);
  }
  const mean = rows.reduce((s, r) => s + Number(r.monthly_separation_rate), 0) / rows.length;
  assert.notEqual(mean, summary_rows[0].monthly_separation_rate);
});
test("DuckDB scans each fact once across trend buckets and repeated column overrides", async () => {
  const q: SemanticQuery = {
    time: { kind: "trailing", count: 12, unit: "month", grain: "month" },
    columns: [
      metric("active_headcount", "current"),
      {
        ...metric("active_headcount", "fixed"),
        time: { kind: "month", month: engine.snapshot.asOfMonth },
      },
      metric("monthly_separation_rate", "rate"),
    ],
  };
  const plan = compileQuery(authorizeCatalog(engine.catalog, admin), engine.snapshot, admin, q);
  const [row] = await engine.run(async (conn) =>
    (
      await conn.runAndReadAll(`EXPLAIN (FORMAT JSON) ${plan.sql}`, plan.params)
    ).getRowObjectsJson(),
  );
  type Operator = { name: string; children: Operator[] };
  function scans(node: Operator): number {
    return (
      Number(node.name === "READ_PARQUET") +
      node.children.reduce((sum, child) => sum + scans(child), 0)
    );
  }
  const roots: Operator[] = JSON.parse(String(row.explain_value));
  assert.equal(
    roots.reduce((sum, node) => sum + scans(node), 0),
    3,
  );
});

test("shares use population denominators before HAVING and latest-bucket Top-N", async () => {
  const q: SemanticQuery = {
    time: { kind: "trailing", count: 3, unit: "month", grain: "month" },
    columns: [
      metric("active_headcount", "n"),
      {
        kind: "percent_of_total",
        metric: "active_headcount",
        key: "share",
        over_dimension: "department_id",
      },
    ],
    dimensions: ["department_id"],
    summary: "grand_total",
  };
  const full = await run(q);
  const top = await run({
    ...q,
    sort: { by: "n", direction: "desc", limit: 3 },
    having: [{ column: "n", op: "gt", value: 1 }],
  });
  const anchor = full.rows
    .filter((r) => r.bucket_idx === 2)
    .sort((a, b) => Number(b.n) - Number(a.n))
    .slice(0, 3);
  for (const i of [0, 1, 2]) {
    const all = full.rows.filter((r) => r.bucket_idx === i),
      selected = top.rows.filter((r) => r.bucket_idx === i);
    near(
      all.reduce((s, r) => s + Number(r.share), 0),
      1,
    );
    assert.deepEqual(
      selected.map((r) => r.department_id),
      anchor.map((r) => r.department_id),
    );
    for (const r of selected) near(r.share, Number(r.n) / Number(full.summary_rows[i].n));
    assert.deepEqual(top.summary_rows[i], full.summary_rows[i]);
  }
});
test("wave privacy masks small groups and recomputes the total over all responses", async () => {
  const q: SemanticQuery = {
    time: { kind: "observation", selection: { kind: "latest" } },
    columns: [metric("q12_favorable_rate", "rate"), metric("q12_respondent_count", "n")],
    dimensions: ["department_id", "age_band", "gender"],
    summary: "grand_total",
  };
  const result = await run(q);
  const small = result.rows.filter((r) => Number(r.n) < 5);
  assert.ok(small.length);
  assert.ok(small.every((r) => r.rate === null));
  const wave = engine.snapshot.timeContext.survey.occurrences!.at(-1)!;
  const groups = await truth(
    "SELECT DISTINCT department_id,age_band,gender FROM read_parquet($1) WHERE wave_id=$2",
    [file("q12_response"), wave.id],
  );
  const key = (r: Record<string, unknown>) =>
    JSON.stringify([r.department_id, r.age_band, r.gender]);
  const observed = new Set(groups.map(key));
  const expected = result.rows.flatMap((r, i) =>
    observed.has(key(r))
      ? ["rate", "n"]
          .filter((col) => r[col] === null)
          .map((column) => ({ column, row: i, summary: false }))
      : [],
  );
  assert.equal(result.metadata.suppressed_count, expected.length);
  assert.deepEqual(result.metadata.suppressed_cells, expected);
  const [t] = await truth(
    "SELECT sum(q12_favorable_item_count)/sum(q12_answered_item_count) AS rate, count(*)::INT AS n FROM read_parquet($1) WHERE wave_id=$2",
    [file("q12_response"), wave.id],
  );
  near(result.summary_rows[0].rate, Number(t.rate));
  near(result.summary_rows[0].n, Number(t.n));
});
test("side-by-side months and releases align on stable department keys, calculate, sort and export", async () => {
  const month = engine.snapshot.asOfMonth,
    prev = shift(month, -1);
  const waves = engine.snapshot.timeContext.survey.occurrences!.slice(-2);
  const q: SemanticQuery = {
    dimensions: ["department_id"],
    time: latest,
    columns: [
      { ...metric("active_headcount", "before"), time: { kind: "month", month: prev } },
      { ...metric("active_headcount", "after"), time: { kind: "month", month } },
      ...waves.map((w, i) => ({
        ...metric("q12_favorable_rate", `wave${i}`),
        time: {
          kind: "observation" as const,
          selection: { kind: "occurrence" as const, id: w.id },
        },
      })),
      {
        kind: "calc",
        key: "delta",
        title: "变化",
        expr: { op: "-", left: "after", right: "before" },
        format: "integer",
      },
    ],
    sort: { by: "delta", direction: "desc" },
  };
  q.columns.push({
    kind: "calc",
    key: "change",
    title: "变化率",
    expr: { op: "pct_diff", left: "after", right: "before" },
    format: "percent",
  });
  const r = await run(q);
  for (const [i, col] of q.columns.entries()) {
    if (col.kind !== "metric") continue;
    const independent = await run({
      time: col.time!,
      dimensions: q.dimensions,
      columns: [metric(col.metric, "v")],
    });
    for (const row of r.rows)
      assert.equal(
        row[col.key],
        independent.rows.find((x) => x.department_id === row.department_id)!.v,
      );
    if (i >= 2)
      assert.equal(
        r.columns.find((x) => x.key === col.key)?.observation?.occurrence?.id,
        waves[i - 2].id,
      );
  }
  for (const [i, row] of r.rows.entries()) {
    assert.ok(row.department_name);
    near(row.delta, Number(row.after) - Number(row.before));
    if (row.before) near(row.change, (Number(row.after) - Number(row.before)) / Number(row.before));
    else assert.equal(row.change, null);
    if (i) assert.ok(Number(r.rows[i - 1].delta) >= Number(row.delta));
  }
  const exported = await csv(engine, admin, q);
  assert.ok(exported.startsWith("\uFEFF期间,部门编码,部门,"));
  assert.ok(exported.includes(waves[0].title));
  assert.ok(exported.includes(prev));
  assert.equal(exported.trimEnd().split("\r\n").length, r.rows.length + 1);
});
test("natural calendar buckets and comparisons evaluate the end-of-bucket stock", async () => {
  const a = engine.snapshot.asOfMonth,
    year = Number(a.slice(0, 4)) - 1;
  const cases: [SemanticQuery["time"], string[]][] = [
    [{ kind: "quarter", year, quarter: 2 }, [`${year}-06`]],
    [{ kind: "year", year, grain: "quarter" }, ["03", "06", "09", "12"].map((m) => `${year}-${m}`)],
    [{ kind: "ytd", grain: "total", compare: "previous_year" }, [a, shift(a, -12)]],
    [
      { kind: "trailing", count: 2, unit: "quarter", grain: "total", compare: "previous_period" },
      [a, shift(a, -6)],
    ],
    [{ kind: "trailing", count: 1, unit: "year", grain: "total" }, [a]],
    [
      {
        kind: "month",
        month: a,
        compare: { kind: "custom", from: shift(a, -3), to: shift(a, -3) },
      },
      [a, shift(a, -3)],
    ],
  ];
  for (const [time, months] of cases) {
    const r = await run({ time, columns: [metric("active_headcount", "n")] });
    assert.deepEqual(
      r.metadata.buckets.map((b) => b.to),
      months,
    );
    for (const [i, end] of months.entries()) {
      const [v] = await truth(
        "SELECT count(*)::INT AS n FROM read_parquet($1) WHERE period_month=$2",
        [file("employee_snapshot"), `${end}-01`],
      );
      assert.equal(r.rows[i].n, v.n);
    }
  }
});
test("observation trend, explicit comparison, as-of and calendar carry-forward retain release identity", async () => {
  const waves = engine.snapshot.timeContext.survey.occurrences!,
    a = waves.at(-1)!,
    b = waves.at(-2)!;
  const query = (time: SemanticQuery["time"]) =>
    run({ time, columns: [metric("q12_respondent_count", "n")] });
  const trend = await query({ kind: "observation", selection: { kind: "trend", from: b.date } });
  assert.deepEqual(
    trend.metadata.buckets.map((v) => v.observation?.occurrence?.id),
    [b.id, a.id],
  );
  const pair = await query({
    kind: "observation",
    selection: { kind: "occurrence", id: a.id, compare_id: b.id },
  });
  assert.deepEqual(
    pair.rows.map((r) => r.n),
    trend.rows.map((r) => r.n).reverse(),
  );
  const asOf = await query({ kind: "observation", selection: { kind: "as_of", date: b.date } });
  assert.equal(asOf.rows[0].n, trend.rows[0].n);
  const carried = await query({ kind: "month", month: shift(b.date.slice(0, 7), 1) });
  assert.equal(carried.rows[0].n, asOf.rows[0].n);
  assert.equal(carried.columns[1].observation?.status, "no_release");
  const current = engine.snapshot.asOfMonth;
  const currentValue = await query({ kind: "month", month: current });
  const latestWave = await query({ kind: "observation", selection: { kind: "latest" } });
  assert.equal(currentValue.rows[0].n, latestWave.rows[0].n);
  assert.equal(currentValue.columns[1].observation?.occurrence?.id, a.id);
  assert.equal(
    currentValue.columns[1].observation?.status,
    current === a.date.slice(0, 7) ? "observed" : "no_release",
  );
  await assert.rejects(query({ kind: "month", month: shift(current, 1) }), /尚未发布/);
  const before = await query({ kind: "month", month: shift(waves[0].date.slice(0, 7), -1) });
  assert.equal(before.rows[0].n, null);
  assert.equal(before.columns[1].observation?.status, "not_observed");
});
test("row scope uses whole path segments, combines grants, and fails closed", async () => {
  const q: SemanticQuery = {
    time: latest,
    columns: [metric("active_headcount", "n")],
    dimensions: ["organization_name", "department_id"],
  };
  const all = (await run(q)).rows;
  const department = String(all[0].department_id),
    organization = String(all.at(-1)!.organization_name);
  const scoped = (organizations: string[], department_ids: string[]): Principal => ({
    ...viewer,
    orgScope: { kind: "scoped", organizations, department_ids },
  });
  for (const [orgs, depts] of [
    [[organization], []],
    [[], [department]],
    [[organization], [department]],
    [[], [department.slice(0, -1)]],
  ] as [string[], string[]][]) {
    assert.deepEqual(
      (await run(q, scoped(orgs, depts))).rows,
      all.filter(
        (r) =>
          orgs.includes(String(r.organization_name)) || depts.includes(String(r.department_id)),
      ),
    );
  }
  assert.equal(
    (await engine.listDimensionValues(scoped([], [department]), "department_id")).values.length,
    1,
  );
  await assert.rejects(run(q, scoped([], [])), ForbiddenError);
  const catalog = authorizeCatalog(engine.catalog, viewer);
  assert.equal(catalog.metrics.has("headcount_variance"), false);
  await assert.rejects(
    run({ time: latest, columns: [metric("headcount_variance")] }, viewer),
    ValidationError,
  );
  await assert.rejects(
    projectRecords(engine, viewer, { query: q, column: "n", cell_coordinates: {} }),
    ForbiddenError,
  );
  const d = engine.catalog.datasets.get("employee_snapshot")!;
  const restricted = {
    ...engine.catalog,
    policies: {
      ...engine.catalog.policies,
      row_level: {
        ...engine.catalog.policies.row_level,
        datasets: { [d.id]: { org_scope: "organization_name", department_path_column: null } },
      },
    },
  };
  assert.throws(
    () => buildDatasetRlsSql(restricted, d, scoped([], [department]), []),
    ForbiddenError,
  );
  assert.match(
    buildDatasetRlsSql(restricted, d, scoped([organization], [department]), [])!,
    / IN /,
  );
});
test("record projections follow the cell, numerator, column filters, search, sorting and pagination", async () => {
  const month = shift(engine.snapshot.asOfMonth, -1);
  const q: SemanticQuery = {
    dimensions: ["department_id"],
    time: latest,
    columns: [
      {
        ...metric("active_headcount", "n"),
        time: { kind: "month", month },
        filters: [{ dimension: "gender", op: "one_of", value: ["女性"] }],
      },
      metric("monthly_separation_rate", "rate"),
      metric("separation_count", "leaves"),
    ],
  };
  const p = { ...viewer, sensitiveScopes: ["restricted_detail"] };
  const r = await run(q, p);
  const row = r.rows.find((r) => Number(r.leaves) > 0 && Number(r.n) > 2)!;
  const input = {
    query: q,
    column: "n",
    cell_coordinates: { department_id: row.department_id },
    limit: 2,
    sort: { member: "employee_id", direction: "asc" as const },
  };
  const first = await projectRecords(engine, p, input);
  assert.equal(first.total_matched, row.n);
  assert.equal(first.rows.length, 2);
  assert.ok(first.has_more);
  assert.ok(
    first.rows.every((r) => r.gender === "女性" && String(r.record_date).startsWith(month)),
  );
  const page = await projectRecords(engine, p, { ...input, offset: 1 });
  assert.deepEqual(page.rows[0], first.rows[1]);
  const match = await projectRecords(engine, p, {
    ...input,
    search: String(first.rows[0].employee_id),
  });
  assert.equal(match.total_matched, 1);
  await assert.rejects(
    projectRecords(engine, p, { ...input, cell_coordinates: { department_id: 1 } }),
    ValidationError,
  );
  const none = await projectRecords(engine, p, { ...input, search: "%_'" });
  assert.equal(none.total_matched, 0);
  const leaves = await projectRecords(engine, p, { ...input, column: "rate" });
  assert.equal(leaves.total_matched, row.leaves);
  assert.equal(leaves.record_set_id, "termination_event");
  await assert.rejects(
    projectRecords(engine, p, { ...input, cell_coordinates: {} }),
    ValidationError,
  );
  await assert.rejects(
    projectRecords(engine, p, {
      ...input,
      query: { ...q, having: [{ column: "n", op: "lt", value: 0 }] },
    }),
    NotFoundError,
  );
});

test("declarative predicates, aggregations, nested arithmetic, YTD and availability guards", () =>
  withSample(async (e) => {
    const columns = [
      "n",
      "valid",
      "units",
      "total",
      "average",
      "minimum",
      "maximum",
      "guard_missing",
      "guard_no_rows",
      "guard_n",
      "ytd_mean",
      "mean_monthly_units",
    ].map((id) => metric(id));
    const { rows } = await executeQuery(e, admin, {
      time: { kind: "range", from: "2025-01", to: "2025-02", grain: "total" },
      columns,
    });
    assert.deepEqual(rows, [
      {
        bucket_idx: 0,
        n: 5,
        valid: 3,
        units: 4,
        total: 10,
        average: 2,
        minimum: 0,
        maximum: 4,
        guard_missing: null,
        guard_no_rows: null,
        guard_n: 70,
        ytd_mean: 5,
        mean_monthly_units: 2.5,
      },
    ]);
    const query: SemanticQuery = {
      time: latest,
      columns: [metric("n")],
      filters: [
        { dimension: "weight", op: "between", value: [1, 4] },
        { dimension: "weight", op: "gte", value: 2 },
        { dimension: "org", op: "one_of", value: ["org"] },
        { dimension: "unit", op: "none_of", value: ["x"] },
      ],
      dimensions: ["band"],
      sort: { by: "dimension", dimension: "band", direction: "asc" },
    };
    const r = await executeQuery(e, admin, query);
    assert.deepEqual(
      r.rows.map((v) => [v.org, v.band, v.n]),
      [
        ["org", "z", 1],
        ["org", "a", 1],
      ],
    );
    for (const [ids, n] of [
      [["p"], 2],
      [["u10"], 1],
      [["u1"], 0],
    ] as [string[], number][]) {
      const scoped = { ...viewer, orgScope: { kind: "scoped" as const, department_ids: ids } };
      const r = await executeQuery(e, scoped, { time: latest, columns: [metric("n")] });
      assert.equal(r.rows[0].n, n);
    }
    for (const role of ["viewer", "analyst"] as const) {
      const c = authorizeCatalog(e.catalog, {
        ...viewer,
        role,
        sensitiveScopes: ["restricted_metrics"],
      });
      for (const id of ["private_support", "masked", "nested"])
        assert.equal(c.metrics.has(id), role === "analyst");
    }
  }));

test("real NULL grouping keys stay distinct from totals and labels track the newest selected period", () =>
  withSample(async (e) => {
    const q: SemanticQuery = {
      time: { kind: "range", from: "2025-01", to: "2025-02", grain: "total" },
      dimensions: ["band"],
      summary: "grand_total",
      columns: [
        metric("n"),
        { kind: "percent_of_total", metric: "n", key: "share", over_dimension: "band" },
      ],
    };
    const r = await executeQuery(e, admin, q);
    const unknown = r.rows.find((row) => row.band === null)!;
    assert.equal(unknown.n, 1);
    assert.equal(unknown.share, 0.25);
    assert.equal(r.summary_rows[0].n, 5);
    assert.equal(r.summary_rows[0].share, 1);
    const mixed: SemanticQuery = {
      time: latest,
      dimensions: ["unit"],
      columns: [
        { ...metric("n", "older"), time: { kind: "month", month: "2025-01" } },
        metric("n", "newer"),
      ],
    };
    const byUnit = await executeQuery(e, admin, mixed);
    assert.deepEqual(
      byUnit.rows.find((r) => r.unit === "u10"),
      { bucket_idx: 0, unit: "u10", label: "new", older: 1, newer: 1 },
    );
    const injected = await csv(e, admin, {
      ...mixed,
      dimensions: ["org"],
      columns: [
        metric("n"),
        {
          kind: "calc",
          title: "=header",
          key: "negative",
          expr: { op: "-", left: "n", right: "double" },
          format: "integer",
        },
        { kind: "calc", title: "Double", key: "double", expr: { op: "+", left: "n", right: "n" } },
      ],
    });
    assert.ok(injected.includes("'=header"));
    assert.ok(injected.includes("'=1+1,1.0,-1,2.0"));
    const escaped = await csv(e, admin, mixed);
    assert.ok(escaped.includes('"""quoted"","'));
  }));

test("atomic refresh retains an in-flight snapshot, clears cached results, and rejects incomplete publications", () =>
  withSample(async (e, dir) => {
    const q: SemanticQuery = { time: latest, columns: [metric("n")] };
    let executions = 0;
    const counted: DuckDbEngine = {
      ...e,
      run(fn) {
        executions++;
        return e.run(fn);
      },
    };
    const first = await executeQuery(counted, admin, q);
    first.rows[0].n = 999;
    const cached = await executeQuery(counted, admin, q);
    assert.equal(cached.rows[0].n, 4);
    assert.equal(executions, 1);
    await executeQuery(counted, viewer, { time: latest, columns: [metric("valid")] });
    await executeQuery(counted, admin, q);
    assert.equal(executions, 3);
    assert.equal(await e.refreshIfChanged(), false);
    const stream = streamExportCsv(e, admin, q);
    await stream.next();
    try {
      const v2 = join(dir, "v2");
      await mkdir(v2);
      assert.deepEqual((await e.listDimensionValues(admin, "org")).values, ["=1+1", "org"]);
      const old = e.snapshot;
      await e.run(async (conn) => {
        await conn.run(
          "COPY (SELECT * FROM read_parquet($1) WHERE weight>0) TO $2 (FORMAT PARQUET)",
          [old.files.get("sample")!, join(v2, "sample.parquet")],
        );
      });
      const manifest = JSON.parse(await readFile(join(dir, "v1", "manifest.json"), "utf8"));
      await writeFile(
        join(v2, "manifest.json"),
        JSON.stringify({ ...manifest, version: "v2", content_fingerprint: "second" }),
      );
      await symlink("v2", join(dir, "next"));
      await rename(join(dir, "next"), join(dir, "current"));
      assert.equal(await e.refreshIfChanged(), true);
      assert.deepEqual((await e.listDimensionValues(admin, "org")).values, ["org"]);
      const next = await executeQuery(e, admin, q);
      assert.equal(next.metadata.snapshot_fingerprint, "second");
      assert.equal(next.rows[0].n, 3);
      assert.match(String((await stream.next()).value), /,4\.0/);
      const broken = join(dir, "broken");
      await mkdir(broken);
      await link(join(v2, "manifest.json"), join(broken, "manifest.json"));
      await symlink("broken", join(dir, "next"));
      await rename(join(dir, "next"), join(dir, "current"));
      await assert.rejects(e.refreshIfChanged());
      assert.equal(e.snapshot.versionDir, await realpath(v2));
      await unlink(join(dir, "current"));
      await symlink("v2", join(dir, "current"));
    } finally {
      await stream.return(undefined);
    }
  }));

test("interactive and streaming row ceilings report the actual full result size before delivery", () =>
  withSample(async (e) => {
    const q: SemanticQuery = { time: latest, dimensions: ["segment"], columns: [metric("n")] };
    await assert.rejects(
      executeQuery(e, admin, q),
      (err) => err instanceof LimitExceededError && err.limit === 2000 && err.actual === 50001,
    );
    await assert.rejects(
      streamExportCsv(e, admin, q).next(),
      (err) => err instanceof LimitExceededError && err.limit === 50000 && err.actual === 50001,
    );
    const values = await e.listDimensionValues(viewer, "segment");
    assert.equal(values.values.length, 200);
    assert.ok(values.truncated);
  }, true));

test("interrupts timed-out work and releases the only connection slot", async () => {
  const e = await createDuckDbEngine({
    catalog: engine.catalog,
    dataDir: root,
    queryTimeoutMs: 200,
    maxConcurrency: 1,
  });
  try {
    const heavy = e.run((conn) => conn.run("SELECT sum(sqrt(i)) FROM range(10000000000) t(i)"));
    const quick = () =>
      e.run(async (conn) => (await conn.runAndReadAll("SELECT 1 AS v")).getRowObjectsJson());
    const waiting = e.acquire(25);
    await Promise.all([
      assert.rejects(heavy, QueryTimeoutError),
      assert.rejects(waiting, QueryTimeoutError),
    ]);
    assert.deepEqual(await quick(), [{ v: 1 }]);
  } finally {
    await e.close();
  }
});

test("public engagement outputs and derived columns mask below-threshold responses", async () => {
  const publicMetrics = [...engine.catalog.metrics.values()].filter(
    (m) => m.domain === "employee_engagement" && !m.internal,
  );
  const { rows } = await run({
    time: { kind: "observation", selection: { kind: "latest" } },
    dimensions: ["department_id", "age_band", "gender"],
    columns: [
      ...publicMetrics.map((m) => metric(m.id)),
      {
        kind: "calc",
        key: "unanswered",
        title: "Unanswered",
        expr: { op: "-", left: "q12_invited_count", right: "q12_responded_count" },
      },
    ],
  });
  const small = rows.filter((row) => Number(row.q12_invited_count) < 5);
  assert.ok(small.length);
  for (const row of small) {
    for (const m of publicMetrics)
      if (m.id !== "q12_invited_count") assert.equal(row[m.id], null, m.id);
    assert.equal(row.unanswered, null);
  }
});
test("only authorized sources supply a shared observation axis and dimension values skip unsupported branches", async () => {
  const catalog = {
    ...engine.catalog,
    policies: {
      ...engine.catalog.policies,
      sensitive_domains: [
        ...engine.catalog.policies.sensitive_domains,
        { id: "survey_only", title: "Survey", domains: ["employee_engagement"] },
      ],
      row_level: {
        ...engine.catalog.policies.row_level,
        datasets: {
          ...engine.catalog.policies.row_level.datasets,
          employee_snapshot: { org_scope: "organization_name", department_path_column: null },
        },
      },
    },
  };
  const e = await createDuckDbEngine({ catalog, dataDir: root });
  try {
    const q: SemanticQuery = {
      time: { kind: "observation", selection: { kind: "latest" } },
      columns: [{ ...metric("active_headcount"), time: latest }],
    };
    await assert.rejects(executeQuery(e, viewer, q), /requires an observation source/);
    assert.ok(!authorizeCatalog(catalog, viewer).visibleTimeSources.has("survey"));
    const directory = resolveOrgDirectory(
      e.snapshot.orgDirectoryIndex,
      authorizeCatalog(catalog, viewer),
      viewer,
    );
    const department = directory.departments[0].department_id;
    const scoped: Principal = {
      ...viewer,
      orgScope: { kind: "scoped", department_ids: [department] },
    };
    assert.deepEqual((await e.listDimensionValues(scoped, "department_id")).values, [department]);
    await assert.rejects(
      executeQuery(e, scoped, { time: latest, columns: [metric("active_headcount")] }),
      ForbiddenError,
    );
  } finally {
    await e.close();
  }
});
test("full admission queues reject work while readiness stays available and stalled exports release slots", () =>
  withSample(async (base, dir) => {
    const e = await createDuckDbEngine({
      catalog: base.catalog,
      dataDir: dir,
      maxConcurrency: 2,
      maxQueue: 1,
      exportConcurrency: 1,
      queryTimeoutMs: 300,
      cacheMaxBytes: 1,
    });
    try {
      const held = await e.acquire(2000),
        second = await e.acquire(2000),
        controller = new AbortController();
      try {
        const waiting = e.acquire(2000, controller.signal);
        await assert.rejects(e.acquire(), /engine busy/);
        assert.equal((await e.health()).ok, true);
        controller.abort();
        await assert.rejects(waiting, QueryTimeoutError);
      } finally {
        held.close();
        second.close();
      }
      const q: SemanticQuery = { time: latest, columns: [metric("n")] };
      const stream = streamExportCsv(e, admin, q);
      await stream.next();
      await new Promise((resolve) => setTimeout(resolve, 150));
      const another = streamExportCsv(e, admin, q);
      const started = another.next();
      const result = await executeQuery(e, admin, q);
      assert.equal(result.rows.length, 1);
      e.cacheAggregate(e.snapshot, "oversized", result);
      assert.equal(e.cached("oversized"), undefined);
      await started;
      await another.return(undefined);
      await assert.rejects(stream.next(), QueryTimeoutError);
    } finally {
      await e.close();
    }
  }));

test("YTD cutoff slices share calendar boundaries across aggregates, exports and records", () =>
  withSample(async (base, dir) => {
    const source = base.catalog.datasets.get("sample")!;
    const n = base.catalog.metrics.get("n")!;
    assert.ok("agg" in n);
    const snapshots = ["date", "timestamp"].map((type) => ({
      ...source,
      id: `cohort_${type}`,
      period_mode: "ytd_snapshot",
      parquet: `cohort_${type}.parquet`,
      dimensions: source.dimensions.filter((d) =>
        ["org", "unit", "label", "record_id"].includes(d.id),
      ),
      hierarchies: [],
      record_set: { ...source.record_set!, id: `cohort_${type}_rows` },
    }));
    const activity = {
      ...snapshots[1],
      id: "activity",
      period_mode: "monthly",
      parquet: "activity.parquet",
      record_set: undefined,
      dimensions: snapshots[1].dimensions.filter((d) => d.id !== "record_id"),
    };
    const catalog = assembleSemanticPackage({
      manifest: base.catalog.manifest,
      datasets: [source, ...snapshots, activity],
      policies: base.catalog.policies,
      metrics: [
        { ...n, time_contract: { aggregation: "sum", window: "ytd" } },
        ...snapshots.map((d) => ({
          ...n,
          id: d.id,
          dataset: d.id,
          format: "integer",
          decimals: 2,
          time_contract: { aggregation: "last", window: "ytd" },
          drilldown: { record_set: d.record_set.id },
        })),
        {
          ...n,
          id: "mean_monthly_units",
          dataset: activity.id,
          agg: { op: "count_distinct", column: "unit" },
          time_contract: { aggregation: "average", window: "selected" },
          drilldown: undefined,
        },
        {
          ...n,
          id: "mean_monthly_activity",
          dataset: activity.id,
          agg: { op: "period_average", value: { op: "count" } },
          time_contract: { aggregation: "average", window: "selected" },
          drilldown: undefined,
        },
        {
          id: "rate",
          domain: n.domain,
          title: "Rate",
          description: "Flow over cumulative cohort",
          format: "percent",
          time_contract: { aggregation: "recompute", window: "ytd" },
          formula: { op: "ratio", left: { metric: "n" }, right: { metric: "cohort_date" } },
        },
      ],
    });
    const version = join(dir, "v1");
    await base.run(async (conn) => {
      for (const [i, dates] of [
        ["DATE '2025-01-01'", "DATE '2025-03-15'", "DATE '2025-03-31'", "DATE '2025-04-01'"],
        [
          "TIMESTAMP '2025-01-31 23:59:59'",
          "TIMESTAMP '2025-03-01 12:00:00'",
          "TIMESTAMP '2025-03-31 23:59:59'",
          "TIMESTAMP '2025-04-01 00:00:00'",
        ],
      ].entries())
        await conn.run(
          `COPY (SELECT *, '/' || unit || '/' AS path FROM (VALUES
            ('org','a','A',${dates[0]},1),
            ('org','a','A',${dates[1]},2),
            ('org','b','B',${dates[2]},3),
            ('org','c','C',${dates[3]},4)
          ) t(org,unit,label,month_date,record_id)) TO $1 (FORMAT PARQUET)`,
          [join(version, snapshots[i].parquet)],
        );
      await conn.run(
        `COPY (SELECT org, unit, label, month_date, path FROM read_parquet($1)
          WHERE month_date >= DATE '2025-03-01') TO $2 (FORMAT PARQUET)`,
        [join(version, snapshots[1].parquet), join(version, activity.parquet)],
      );
    });
    await writeFile(
      join(version, "manifest.json"),
      JSON.stringify({
        schema_version: 2,
        version: "v1",
        content_fingerprint: "cutoff",
        as_of_month: "2025-04",
        files: Object.fromEntries([source, ...snapshots, activity].map((d) => [d.parquet, {}])),
      }),
    );
    const e = await createDuckDbEngine({ catalog, dataDir: dir });
    try {
      const march = { kind: "month", month: "2025-03" } as const;
      const query: SemanticQuery = {
        time: march,
        columns: [
          metric("n"),
          ...snapshots.map((d) => ({ ...metric(d.id), time: march })),
          metric("rate"),
        ],
      };
      const result = await executeQuery(e, admin, query);
      const [row] = result.rows;
      assert.deepEqual(result.rows, [
        { bucket_idx: 0, n: null, cohort_date: 2, cohort_timestamp: 2, rate: null },
      ]);
      const period = { from: "2025-01", to: "2025-03" };
      for (const column of result.columns.filter((c) => c.metric && row[c.key] !== null)) {
        assert.equal(column.value_basis, "ytd");
        assert.deepEqual(column.period, period);
        assert.deepEqual(column.periods?.[0].evaluated, period);
      }

      const [header, values] = (await csv(e, admin, query))
        .trim()
        .split("\r\n")
        .map((line) => line.split(","));
      for (const d of snapshots) {
        const index = result.columns.findIndex((column) => column.key === d.id);
        assert.equal(header[index], "Measure（2025-01 至 2025-03）");
        assert.equal(values[index], "2");
        assert.equal(
          values[index],
          formatValue(row[d.id], { ...result.columns[index], decimals: 2 }),
        );
      }
      const onlySnapshots: SemanticQuery = {
        time: march,
        columns: snapshots.map((d) => metric(d.id)),
      };
      assert.deepEqual(
        (
          await executeQuery(e, admin, {
            ...onlySnapshots,
            time: { kind: "month", month: "2025-02" },
          })
        ).rows,
        [{ bucket_idx: 0, cohort_date: null, cohort_timestamp: null }],
      );
      assert.deepEqual(
        (
          await executeQuery(e, admin, {
            ...onlySnapshots,
            filters: [{ dimension: "org", op: "one_of", value: ["absent"] }],
          })
        ).rows,
        [{ bucket_idx: 0, cohort_date: 0, cohort_timestamp: 0 }],
      );
      const average = await executeQuery(e, admin, {
        time: { kind: "range", from: "2025-03", to: "2025-04", grain: "total" },
        columns: [metric("mean_monthly_units"), metric("mean_monthly_activity")],
      });
      assert.deepEqual(average.rows, [
        { bucket_idx: 0, mean_monthly_units: 1.5, mean_monthly_activity: 1.5 },
      ]);

      const db = await openSqlite(":memory:");
      try {
        await migrateDatabase(db);
        const { inspectRecords } = createServices(db, e, "http://localhost").query;
        for (const d of snapshots) {
          const page = await inspectRecords(admin, { query, column: d.id, cell_coordinates: {} });
          assert.equal(recordsPage.parse(page).period_label, "2025-01 至 2025-03");
          assert.ok(!Object.hasOwn(page, "resolution"));
          assert.equal(page.total_matched, 2);
          assert.deepEqual(
            page.rows.map((row) => row.record_id),
            [2, 3],
          );
        }
        const audit = db
          .prepare("SELECT period_label FROM record_projection_audit ORDER BY id")
          .all() as { period_label: string }[];
        assert.deepEqual(
          audit.map((entry) => entry.period_label),
          ["2025-01/2025-03", "2025-01/2025-03"],
        );
      } finally {
        db.close();
      }
    } finally {
      await e.close();
    }
  }));

test("organization directories resolve visible names, paths and coverage within the principal's scope", () =>
  withSample(async (base, dir) => {
    const source = base.catalog.datasets.get("sample")!;
    const n = base.catalog.metrics.get("n")!;
    assert.ok("agg" in n);
    const observations = ["directory", "restricted"].map((id) => ({
      ...source,
      id,
      parquet: `${id}.parquet`,
      dimensions: source.dimensions.filter((d) => ["org", "unit", "label"].includes(d.id)),
      hierarchies: [],
      record_set: undefined,
    }));
    const catalog = assembleSemanticPackage({
      manifest: {
        ...base.catalog.manifest,
        org_scope: {
          ...base.catalog.manifest.org_scope,
          department_tree: {
            ...base.catalog.manifest.org_scope.department_tree!,
            label_path_column: "labels",
          },
        },
      },
      datasets: [source, ...observations],
      policies: base.catalog.policies,
      metrics: [
        n,
        ...observations.map(({ id }) => ({
          ...n,
          id,
          dataset: id,
          drilldown: undefined,
          sensitivity: id === "restricted" ? "restricted" : undefined,
        })),
      ],
    });
    const version = join(dir, "v1");
    await base.run(async (conn) => {
      await conn.run(
        `COPY (SELECT * FROM (VALUES
          ('former','moved','Original','/root/old/moved/','["Root","Old","Original"]',DATE '2025-01-01'),
          ('new','moved','New name','/root/new/moved/','["Root","New team","New name"]',DATE '2025-03-01'),
          ('other','sibling','Sibling','/root/other/sibling/','["Root","Other","Sibling"]',DATE '2025-03-01'),
          ('other','a','A','/b/a/',NULL,DATE '2025-02-01'),
          ('other','b','B','/a/b/',NULL,DATE '2025-03-01')
        ) t(org,unit,label,path,labels,month_date)) TO $1 (FORMAT PARQUET)`,
        [join(version, "directory.parquet")],
      );
      await conn.run(
        `COPY (SELECT * FROM (VALUES
          ('hidden','moved','Restricted name','/root/hidden/moved/','["Restricted root","Hidden team","Restricted name"]',DATE '2025-04-01'),
          ('hidden','secret','Secret','/secret/','["Secret"]',DATE '2025-03-01')
        ) t(org,unit,label,path,labels,month_date)) TO $1 (FORMAT PARQUET)`,
        [join(version, "restricted.parquet")],
      );
    });
    await writeFile(
      join(version, "manifest.json"),
      JSON.stringify({
        schema_version: 2,
        version: "v1",
        content_fingerprint: "directory",
        files: { "sample.parquet": {}, "directory.parquet": {}, "restricted.parquet": {} },
      }),
    );
    const e = await createDuckDbEngine({ catalog, dataDir: dir });
    const db = await openSqlite(":memory:");
    try {
      await migrateDatabase(db);
      const service = createServices(db, e, "http://localhost").catalog;
      const result = service.getOrgDirectory(viewer);
      assert.deepEqual(result, service.getCatalog(viewer).org_directory);
      assert.deepEqual(result.organizations, ["=1+1", "former", "new", "org", "other"]);
      const byId = (id: string) => result.departments.find((d) => d.department_id === id);
      assert.equal(byId("secret"), undefined);
      assert.equal(byId("hidden"), undefined);
      assert.deepEqual(byId("root"), {
        department_id: "root",
        department_name: "Root",
        department_id_path: "/root/",
        organization: null,
        parent_id: null,
        covered_by: [],
      });
      assert.deepEqual(byId("moved"), {
        department_id: "moved",
        department_name: "New name",
        department_id_path: "/root/new/moved/",
        organization: "new",
        parent_id: "new",
        covered_by: ["root"],
      });
      assert.equal(byId("a")?.parent_id, null);
      assert.equal(byId("b")?.parent_id, "a");
      assert.equal(
        service.getOrgDirectory(admin).departments.find((d) => d.department_id === "moved")
          ?.department_name,
        "Restricted name",
      );

      const scoped = service.getOrgDirectory({
        ...viewer,
        orgScope: { kind: "scoped", department_ids: ["old"] },
      });
      assert.deepEqual(scoped.organizations, ["former"]);
      assert.deepEqual(
        scoped.departments.map((d) => [
          d.department_id,
          d.department_name,
          d.parent_id,
          d.covered_by,
          d.organization,
        ]),
        [
          ["root", "Root", null, [], "former"],
          ["old", "Old", "root", ["root"], "former"],
          ["moved", "Original", "old", ["root", "old"], "former"],
        ],
      );
    } finally {
      db.close();
      await e.close();
    }
  }));

test("publication verification rejects malformed department paths and label paths", () =>
  withSample(async (base, dir) => {
    const source = base.catalog.datasets.get("sample")!;
    const catalog = assembleSemanticPackage({
      manifest: {
        ...base.catalog.manifest,
        org_scope: {
          ...base.catalog.manifest.org_scope,
          department_tree: {
            ...base.catalog.manifest.org_scope.department_tree!,
            label_path_column: "labels",
          },
        },
      },
      datasets: [source],
      metrics: [...base.catalog.metrics.values()],
      policies: base.catalog.policies,
    });
    const version = join(dir, "v1");
    await base.run((conn) => verifyPublication(catalog, version, conn));
    await verifyDataDirectory(catalog, dir);
    for (const [path, label, type, message] of [
      ["root/unit/", null, "VARCHAR", /invalid department path/],
      ["/root//unit/", null, "VARCHAR", /invalid department path/],
      ["1", null, "INTEGER", /path: expected VARCHAR/],
      [null, '["unit"]', "VARCHAR", /invalid department label path/],
      ["/unit/", "[", "VARCHAR", /invalid department label path/],
      ["/unit/", '"unit"', "VARCHAR", /invalid department label path/],
      ["/root/unit/", '["root",null]', "VARCHAR", /invalid department label path/],
      ["/unit/", "[3]", "VARCHAR", /invalid department label path/],
      ["/root/unit/", '["unit"]', "VARCHAR", /invalid department label path/],
    ] as const) {
      await base.run((conn) =>
        conn.run(
          `COPY (SELECT org, unit, label, band, weight, month_date, segment, record_id,
                        low, high, stamp, $1::${type} AS path, $2::VARCHAR AS labels
                 FROM read_parquet($3) LIMIT 1) TO $4 (FORMAT PARQUET)`,
          [path, label, join(version, "sample.parquet"), join(version, "invalid.parquet")],
        ),
      );
      await rename(join(version, "invalid.parquet"), join(version, "sample.parquet"));
      await assert.rejects(
        base.run((conn) => verifyPublication(catalog, version, conn)),
        message,
      );
      await assert.rejects(verifyDataDirectory(catalog, dir), message);
    }
  }));
