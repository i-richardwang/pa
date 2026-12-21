import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  CalendarGrainSchema,
  TimeUnitSchema,
  compileHybridUnit,
  composeView,
  defineCatalog,
  executeUnit,
  isPersonIdentity,
  NULL_FILTER_HINT,
  stampPhysicalTypes,
  UnitRegistry,
  verifyInvariants,
  ViewFilterSchema,
  type ViewFilter,
  type AnalysisUnit,
} from "../src/index.ts";
import { VIEWERS } from "./fixture.ts";

const instance = await DuckDBInstance.create(":memory:");
after(() => instance.closeSync());
const conn = await instance.connect();
try {
  await conn.run(`CREATE TABLE hires AS SELECT * FROM (VALUES
 ('p1','A','高级',3),('p2','A','高级',2),('p3','B','初级',1),('p4','B',NULL,NULL)
 ) t(person,org,band,score) CROSS JOIN (SELECT DATE '2025-09-01' AS dt);
 CREATE TABLE history AS SELECT * FROM (VALUES ('p1','A','专家',4),('p3','B','高级',3)) t(person,org,band,score) CROSS JOIN (SELECT DATE '2026-09-01' AS dt);
 CREATE TABLE survival AS SELECT person, dt, band FROM history;
 CREATE TABLE survey AS SELECT 'A' org, i::VARCHAR AS response, DATE '2026-09-01' dt FROM range(6) r(i);`);
} finally {
  conn.closeSync();
}
const base = { time_column: "dt", org_scope: { org_column: "org", context_label: "归属组织" } };
const common = { dt: { scalar: "date", title: "日期" }, org: { scalar: "string", title: "组织" } };
const entity = {
  ...base,
  privacy_tier: "governed_business",
  entity: "participant",
  time_grain: "month",
  columns: {
    ...common,
    person: {
      scalar: "string",
      title: "成员编号",
      identity: { class: "entity_key", entity: "participant", person_entity: true },
    },
    band: { scalar: "string", title: "职级" },
    score: { scalar: "number", title: "得分" },
  },
};
const catalog = defineCatalog({
  sources: {
    hires: { ...entity, id: "hires", title: "入职记录", role: "entity_event", table_ref: "hires" },
    history: {
      ...entity,
      id: "history",
      title: "期末快照",
      role: "entity_state",
      table_ref: "history",
    },
    survival: {
      id: "survival",
      title: "存续登记",
      role: "entity_survival",
      table_ref: "survival",
      privacy_tier: entity.privacy_tier,
      entity: entity.entity,
      time_column: "dt",
      time_grain: "month",
      columns: {
        person: entity.columns.person,
        dt: common.dt,
        band: { scalar: "string", title: "期末等级" },
      },
    },
    survey: {
      ...base,
      id: "survey",
      title: "问卷",
      role: "anonymous_survey",
      privacy_tier: "strict_anonymous",
      time_grain: "wave",
      table_ref: "survey",
      safe_slice_dimensions: ["org"],
      k_anonymity: 5,
      columns: {
        ...common,
        response: {
          scalar: "string",
          title: "答卷",
          identity: { class: "anonymous_key", entity: "answer" },
        },
      },
    },
  },
});
const registry = new UnitRegistry();
const clock = { kind: "point", at: "2026-09" } as const;
const manifest = {
  vintage: "v1",
  published_at: "2026-09-30",
  watermarks: { survival: "2026-09", hires: "2025-09", history: "2026-09", survey: "2026-09" },
};
const ctx = { instance, registry, viewer: VIEWERS.all, catalog, clock, manifest };
const scan = { id: "base", op: "scan", source: "hires", time: "all_history" };
const count = {
  id: "counts",
  op: "aggregate",
  from: "base",
  by: [],
  measures: { n: { op: "count" } },
};
const unit = (id: string, steps: unknown[]) =>
  registry.register(compileHybridUnit({ id, title: id, steps }));
const size = unit("size", [scan, count]);
const survey = unit("wave", [
  {
    id: "responses",
    op: "survey_summarize",
    source: "survey",
    time: "at(clock)",
    by: ["org"],
    measures: { n: { op: "count" } },
  },
]);
async function filtered(metric: AnalysisUnit, ...filters: ViewFilter[]) {
  const view = composeView({
    ...ctx,
    view: {
      id: "report",
      title: "报告",
      space: "personal",
      metrics: [{ unit_id: metric.id }],
      filters,
    },
  });
  const res = await executeUnit({ ...ctx, ...view });
  if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
  return res.result;
}

test("cohort filters follow attribution, keeping promotions visible to the outcome lookup", async () => {
  const retained = unit("retained", [
    scan,
    { id: "snap", op: "scan", source: "history", time: "at(clock)" },
    {
      id: "paired",
      op: "left_join",
      left: "base",
      right: "snap",
      on: ["person"],
      org_attribution: "left",
      right_prefix: "after_",
    },
    {
      ...count,
      from: "paired",
      measures: { n: { op: "count" }, kept: { op: "count", where: "after_band IS NOT NULL" } },
    },
  ]);
  const r = await filtered(retained, { column: "band", op: "eq", value: "高级" });
  assert.equal(r.rows[0]?.n?.value, 2);
  assert.equal(r.rows[0]?.kept?.value, 1);
  assert.match(r.narrative.caliber.filters.join(), /人群前置筛选.*高级/);
  assert.match(
    r.narrative.caliber.metrics[0]!.time_window!,
    /入职记录.*全历史.*期末快照.*观察月末/,
  );
  for (const [op, expected] of [
    ["semi_join", 1],
    ["anti_join", 1],
  ] as const) {
    const m = unit(op, [
      scan,
      { id: "snap", op: "scan", source: "history", time: "at(clock)" },
      { id: "paired", op, left: "base", right: "snap", on: ["person"] },
      { ...count, from: "paired" },
    ]);
    assert.equal(
      (await filtered(m, { column: "band", op: "eq", value: "高级" })).rows[0]?.n?.value,
      expected,
    );
  }
});

test("right attribution selects the right cohort and shared lookup prefixes stay intact", async () => {
  const right = unit("right_anchor", [
    scan,
    { id: "snap", op: "scan", source: "history", time: "at(clock)" },
    {
      id: "paired",
      op: "left_join",
      left: "base",
      right: "snap",
      on: ["person"],
      org_attribution: "right",
      right_prefix: "after_",
    },
    {
      ...count,
      from: "paired",
      measures: { n: { op: "count" }, matched: { op: "count", where: "after_band IS NOT NULL" } },
    },
  ]);
  const row = (await filtered(right, { column: "band", op: "eq", value: "高级" })).rows[0]!;
  assert.equal(row.n?.value, 4);
  assert.equal(row.matched?.value, 1);
  const shared = unit("shared_prefix", [
    scan,
    { id: "shared", op: "filter", from: "base", where: "score IS NOT NULL" },
    {
      id: "paired",
      op: "left_join",
      left: "shared",
      right: "shared",
      on: ["org"],
      org_attribution: "left",
      right_prefix: "peer_",
    },
    { ...count, from: "paired" },
  ]);
  assert.equal(
    (await filtered(shared, { column: "score", op: "eq", value: 3 })).rows[0]?.n?.value,
    2,
  );
});

test("survival lookup and window descriptions retain lineage, partition and order", async () => {
  const metric = unit("follow_up", [
    scan,
    {
      id: "ranked",
      op: "window",
      from: "base",
      by: ["org"],
      order: ["score desc"],
      functions: { rn: { fn: "row_number" } },
    },
    {
      id: "seen",
      op: "attach_survival",
      from: "ranked",
      source: "survival",
      entity_col: "person",
      time: "at(clock)",
      right_prefix: "end_",
    },
    { ...count, from: "seen", measures: { kept: { op: "count", where: "end_band IS NOT NULL" } } },
  ]);
  const r = await filtered(metric, { column: "band", op: "eq", value: "高级" });
  assert.equal(r.rows[0]?.kept?.value, 1);
  const card = r.narrative.caliber;
  assert.match(card.metrics[0]!.formula, /期末等级/);
  assert.match(card.metrics[0]!.time_window!, /入职记录.*全历史.*存续登记.*观察月末/);
  assert.match(
    card.exploration_stages!.map((s) => s.detail).join(),
    /组织.*分组.*「得分」降序.*存续登记/,
  );
});

test("comparison, membership and null filters execute with SQL null semantics", async () => {
  const cases: [ViewFilter, number][] = [
    [{ column: "score", op: "eq", value: 2 }, 1],
    [{ column: "score", op: "neq", value: 2 }, 2],
    [{ column: "score", op: "in", values: [1, 3] }, 2],
    [{ column: "score", op: "not_in", values: [1, 3] }, 1],
    [{ column: "score", op: "gt", value: 2 }, 1],
    [{ column: "score", op: "gte", value: 2 }, 2],
    [{ column: "score", op: "lt", value: 2 }, 1],
    [{ column: "score", op: "lte", value: 2 }, 2],
    [{ column: "score", op: "is_null" }, 1],
    [{ column: "score", op: "is_not_null" }, 3],
  ];
  for (const [f, n] of cases) assert.equal((await filtered(size, f)).rows[0]?.n?.value, n, f.op);
  for (const bad of [
    { op: "is_null", value: 1 },
    { op: "gt", value: null },
    { op: "not_in", values: [] },
  ]) {
    assert.equal(ViewFilterSchema.safeParse({ column: "score", ...bad }).success, false);
  }
});

test("equality and membership filters reject null and point to the null operators", () => {
  for (const bad of [
    { op: "eq", value: null },
    { op: "neq", value: null },
    { op: "in", values: [1, null] },
    { op: "not_in", values: [null] },
  ]) {
    const parsed = ViewFilterSchema.safeParse({ column: "score", ...bad });
    assert.equal(parsed.success, false, bad.op);
    assert.ok(
      parsed.error?.issues.some((issue) => issue.message === NULL_FILTER_HINT),
      bad.op,
    );
  }
  assert.match(NULL_FILTER_HINT, /is_null \/ is_not_null/);
});

test("wave clocks match the published month and strict surveys only accept safe equality and sets", async () => {
  for (const f of [
    { column: "org", op: "eq", value: "A" },
    { column: "org", op: "in", values: ["A"] },
  ] satisfies ViewFilter[])
    assert.equal((await filtered(survey, f)).rows[0]?.n?.value, 6);
  for (const op of ["neq", "gt", "gte", "lt", "lte", "is_null", "is_not_null", "not_in"] as const) {
    const f = ViewFilterSchema.parse({
      column: "org",
      op,
      ...(op === "not_in" ? { values: ["A"] } : op.startsWith("is_") ? {} : { value: "A" }),
    });
    await assert.rejects(filtered(survey, f), /STRICT_ANONYMOUS_FILTER_FORBIDDEN/);
  }
  await assert.rejects(
    filtered(survey, { column: "dt", op: "eq", value: "2026-09-01" }),
    /STRICT_ANONYMOUS_FILTER_FORBIDDEN/,
  );
});

test("renamed output dimensions are sliced after aggregation and titled local measures expand", async () => {
  const metric = unit("sliced", [
    scan,
    {
      ...count,
      by: ["org"],
      measures: {
        n: { op: "count", title: "总量" },
        rated: { op: "count", column: "score", title: "已评估" },
      },
    },
    {
      id: "ratio",
      op: "derive",
      from: "counts",
      cols: { coverage: { expr: "rated / n", title: "覆盖率" } },
    },
    { id: "out", op: "select", from: "ratio", cols: ["org as category", "coverage"] },
  ]);
  const r = await filtered(metric, { column: "category", op: "eq", value: "B" });
  assert.equal(r.rows.length, 1);
  assert.equal(r.rows[0]?.coverage?.value, 0.5);
  assert.match(r.narrative.caliber.filters.join(), /结果后置切片/);
  assert.match(r.narrative.caliber.metrics[0]!.formula, /得分.*非空计数.*÷.*记录数/);
});

test("SQL date_sub and invariant evaluator agree on signed anniversaries, leap days and short months", async () => {
  const cols: Record<string, string> = {};
  const pairs = [
    ["2025-12-31", "2026-01-01"],
    ["2025-01-31", "2025-02-01"],
    ["2025-01-01", "2026-01-01"],
    ["2024-02-29", "2025-02-28"],
    ["2025-01-31", "2025-02-28"],
    ["2024-01-31", "2024-02-28"],
    ["2024-01-31", "2024-02-29"],
    ["2024-03-31", "2024-03-31"],
  ];
  for (const [i, [start, end]] of pairs.entries()) {
    for (const u of TimeUnitSchema.options) {
      cols[`forward_${u}_${i}`] = `date_diff('${u}',DATE '${start}',DATE '${end}')`;
      cols[`reverse_${u}_${i}`] = `date_diff('${u}',DATE '${end}',DATE '${start}')`;
    }
  }
  for (const u of CalendarGrainSchema.options)
    cols[`trunc_${u}`] = `date_trunc('${u}', DATE '2026-01-01')`;
  const metric = compileHybridUnit({
    id: "dates",
    steps: [scan, count, { id: "result", op: "derive", from: "counts", cols }],
    invariants: Object.entries(cols).map(([id, expr]) => ({
      id,
      description: id,
      scope: "row",
      clock,
      expr: `${id} = ${expr}`,
    })),
  });
  const sql = await executeUnit({ ...ctx, unit: metric });
  if (!sql.ok) assert.fail(JSON.stringify(sql.diagnostics));
  const row = sql.result.rows[0]!;
  assert.deepEqual(
    [
      row.forward_year_0?.value,
      row.forward_month_1?.value,
      row.forward_year_2?.value,
      row.trunc_week?.value,
    ],
    [0, 0, 1, "2025-12-29"],
  );
  const verified = await verifyInvariants({ ...ctx, unit: metric });
  assert.ok(verified.ok && verified.outcomes.every((o) => o.passed), JSON.stringify(verified));
});

test("executor enforces row bounds, interruption and publication-scoped verification", async () => {
  const verified = await stampPhysicalTypes(instance, catalog, manifest.vintage);
  const input = { ...ctx, unit: size, catalog: verified };
  assert.equal((await executeUnit({ ...input, max_rows: 1 })).ok, true);
  const oversized = await executeUnit({ ...input, max_rows: 0 });
  assert.ok(!oversized.ok);
  assert.deepEqual(
    oversized.diagnostics.map((d) => [d.code, d.node_id, d.disposition]),
    [["RESULT_TOO_LARGE", size.output, "retry_with_fix"]],
  );
  assert.match(oversized.diagnostics[0]!.message, /超过 0 行上限/);
  assert.match(oversized.diagnostics[0]!.suggestion, /筛选条件/);
  await assert.rejects(executeUnit({ ...input, max_rows: -1 }), /max_rows/);
  await assert.rejects(executeUnit({ ...input, signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  const controller = new AbortController();
  let interrupted = 0;
  const observed = Object.create(instance);
  observed.connect = async () => {
    const c = await instance.connect();
    const interrupt = c.interrupt.bind(c),
      read = c.runAndReadAll.bind(c);
    c.interrupt = () => {
      interrupted++;
      interrupt();
    };
    c.runAndReadAll = (sql, params) => {
      assert.doesNotMatch(sql, /DESCRIBE|parquet_schema/i);
      const pending = read(sql, params);
      controller.abort();
      return pending;
    };
    return c;
  };
  await assert.rejects(executeUnit({ ...input, instance: observed, signal: controller.signal }), {
    name: "AbortError",
  });
  assert.equal(interrupted, 1);
  const changed = structuredClone(verified);
  changed.sources.hires!.columns.score!.scalar = "string";
  const result = await executeUnit({
    ...input,
    catalog: changed,
    manifest: { ...manifest, vintage: "v2" },
  });
  assert.ok(!result.ok && result.diagnostics.some((d) => d.code === "CATALOG_INVALID"));
});

test("catalog identity metadata takes precedence over the legacy entity default", () => {
  const key = { class: "entity_key", entity: "employee" } as const;
  assert.ok(isPersonIdentity(key));
  assert.ok(!isPersonIdentity({ ...key, person_entity: false }));
  assert.ok(isPersonIdentity({ ...key, entity: "participant", person_entity: true }));
  assert.ok(!isPersonIdentity({ ...key, entity: "project" }));
});

test("catalog rejects unknown hierarchy and label columns", () => {
  for (const field of [{ hierarchy: ["org", "missing"] }, { dept_label_column: "missing" }]) {
    const invalid = structuredClone(catalog);
    Object.assign(invalid.sources.hires!.org_scope!, field);
    assert.throws(() => defineCatalog(invalid), /CATALOG_INVALID.*missing/);
  }
});
