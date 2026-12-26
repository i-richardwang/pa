import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { CalendarGrainSchema, TimeUnitSchema } from "../src/protocol/schema_primitives.ts";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import {
  aggregateText,
  formatRowStep,
  resolveLeafLabels,
  termText,
  type RowStep,
} from "../src/protocol/reading.ts";
import { composeView } from "../src/engine/view.ts";
import { defineCatalog, isPersonIdentity } from "../src/engine/catalog.ts";
import { executeUnit, stampPhysicalTypes, verifyInvariants } from "../src/engine/executor.ts";
import {
  NULL_FILTER_HINT,
  ViewFilterSchema,
  type ViewFilter,
} from "../src/protocol/view_filter.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { originsOf } from "../src/engine/population.ts";
import { buildDefinition } from "../src/engine/definition.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import type { AnalysisUnit } from "../src/engine/ir.ts";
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
 CREATE TABLE survey AS SELECT 'A' org, i::VARCHAR AS response, DATE '2026-09-01' dt FROM range(6) r(i);
 CREATE TABLE rehires AS SELECT * FROM (VALUES
  ('r1','A','初级',1,DATE '2025-01-01'),('r1','B','高级',2,DATE '2025-10-01'),('r2','A','初级',3,DATE '2025-03-01')
 ) t(person,org,band,score,dt);
 CREATE TABLE ladder AS SELECT * FROM (VALUES
  ('l1','A','专家'),('l2','A','中级'),('l3','A','初级'),('l4','B','管理'),('l5','B','初级'),('l6','B',NULL),('l7','C','高级')
 ) t(person,org,band) CROSS JOIN (SELECT DATE '2026-08-01' AS dt, NULL::INTEGER AS score, '2026-08-01' AS batch);
 CREATE TABLE quota AS SELECT * FROM (VALUES ('A',5),('B',4)) t(org,planned) CROSS JOIN (SELECT DATE '2026-09-01' AS dt);`);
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
    hires: {
      ...entity,
      id: "hires",
      title: "入职记录",
      role: "entity_event",
      table_ref: "hires",
      unique_keys: [["person", "dt"]],
    },
    rehires: {
      ...entity,
      id: "rehires",
      title: "再入职记录",
      role: "entity_event",
      table_ref: "rehires",
      unique_keys: [["person", "dt"]],
    },
    ladder: {
      ...entity,
      id: "ladder",
      title: "职级花名册",
      role: "entity_event",
      table_ref: "ladder",
      unique_keys: [["person", "dt"]],
      columns: {
        ...entity.columns,
        band: { ...entity.columns.band, ordered_values: ["初级", "中级", "高级", "专家", "管理"] },
        batch: { scalar: "string", title: "批次" },
      },
    },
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
    quota: {
      ...base,
      id: "quota",
      title: "编制计划",
      role: "org_aggregate",
      privacy_tier: "governed_business",
      time_grain: "month",
      table_ref: "quota",
      columns: { ...common, planned: { scalar: "number", title: "编制数" } },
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
  watermarks: {
    survival: "2026-09",
    hires: "2025-09",
    rehires: "2025-10",
    ladder: "2026-08",
    history: "2026-09",
    survey: "2026-09",
    quota: "2026-09",
  },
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

/** The definition of the one metric behind a filtered view, as each of its columns has it. */
const metricReading = ({ reading }: Awaited<ReturnType<typeof filtered>>) =>
  Object.values(reading.uses)[0]!.reading;

/** Which filters narrow the rows a result counts, and which only pick among its finished cells. */
function filtersOf({ checked }: Awaited<ReturnType<typeof filtered>>) {
  const reading = buildDefinition(checked);
  const words = { labels: resolveLeafLabels(undefined, reading) };
  const conditions = (steps: RowStep[]) =>
    steps.flatMap((s) => (s.r === "filter" ? [termText(s.where, words)] : []));
  const rows = Object.values(reading.rows).flatMap((r) => conditions(r.steps));
  return { rows: [...new Set(rows)], cells: conditions(reading.result) };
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
  assert.deepEqual(filtersOf(r), { rows: ["职级 = 高级"], cells: [] });
  // The definition stays as authored; what the view narrows it by is a fact of the run.
  assert.deepEqual(
    r.run_facts.view_filters.map(({ filter }) => filter),
    [{ column: "band", op: "eq", value: "高级" }],
  );
  assert.deepEqual(
    Object.values(metricReading(r).rows).map((rows) =>
      rows.steps.map((s) => (s.r === "read" ? `${s.source_title} ${s.time_label}` : s.r)),
    ),
    [["入职记录 全历史", "match"], ["期末快照 观察月末"]],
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

const snap = { id: "snap", op: "scan", source: "history", time: "at(clock)" };
const band = (value: string): ViewFilter => ({ column: "band", op: "eq", value });

test("right attribution with a prefix resolves every filter column by lineage", async () => {
  const paired = {
    id: "paired",
    op: "left_join",
    left: "base",
    right: "snap",
    on: ["person"],
    org_attribution: "right",
    right_prefix: "after_",
  };
  const matched = { op: "count", where: "after_band IS NOT NULL" };
  const total = unit("right_anchor", [
    scan,
    snap,
    paired,
    { ...count, from: "paired", measures: { n: { op: "count" }, matched } },
  ]);
  // `band` is the hire-time column of the counted hires, never the renamed snapshot column.
  const row = (await filtered(total, band("高级"))).rows[0]!;
  assert.equal(row.n?.value, 2);
  assert.equal(row.matched?.value, 1);
  await assert.rejects(
    filtered(total, { column: "after_band", op: "eq", value: "高级" }),
    /REFERENCE_UNKNOWN.*after_band.*确定统计对象/,
  );
  const byOrg = unit("right_anchor_by_org", [
    scan,
    snap,
    paired,
    { ...count, from: "paired", by: ["after_org"], measures: { n: { op: "count" } } },
  ]);
  const cells = (r: Awaited<ReturnType<typeof filtered>>) =>
    r.rows.map((x) => [x.after_org?.value, x.n?.value]).toSorted();
  // The attributed organization is an output dimension: slicing it keeps exactly that cell.
  const sliced = await filtered(byOrg, { column: "after_org", op: "eq", value: "B" });
  assert.deepEqual(cells(sliced), [["B", 1]]);
  assert.deepEqual(filtersOf(sliced), { rows: [], cells: ["对应记录的组织 = B"] });
  // The hire-time organization narrows the hires, leaving the snapshot lookup whole.
  const hired = await filtered(byOrg, { column: "org", op: "eq", value: "B" });
  assert.deepEqual(cells(hired), [
    [null, 1],
    ["B", 1],
  ]);
});

test("an entity-layer aggregate on the lookup side is never filtered as a cohort", async () => {
  const metric = unit("best_after", [
    scan,
    snap,
    {
      id: "best",
      op: "aggregate",
      from: "snap",
      by: ["person"],
      measures: { top: { op: "max", column: "score" } },
    },
    {
      id: "paired",
      op: "left_join",
      left: "base",
      right: "best",
      on: ["person"],
      org_attribution: "left",
      right_prefix: "after_",
    },
    {
      ...count,
      from: "paired",
      measures: { n: { op: "count" }, kept: { op: "count", where: "after_top IS NOT NULL" } },
    },
  ]);
  // p1 is 高级 at hire and 专家 in the snapshot: its outcome row must survive the filter.
  const row = (await filtered(metric, band("高级"))).rows[0]!;
  assert.equal(row.n?.value, 2);
  assert.equal(row.kept?.value, 1);
});

test("semi, anti and inner joins anchor the population as the type checker does", async () => {
  for (const [op, expected] of [
    ["semi_join", 1],
    ["anti_join", 0],
  ] as const) {
    const m = unit(`${op}_attributed`, [
      scan,
      snap,
      { id: "paired", op, left: "base", right: "snap", on: ["person"], org_attribution: "right" },
      { ...count, from: "paired" },
    ]);
    // Only p3 is 初级 at hire, and p3 is in the snapshot, where nobody is 初级.
    assert.equal((await filtered(m, band("初级"))).rows[0]?.n?.value ?? 0, expected, op);
  }
  const inner = unit("inner_pair", [
    scan,
    snap,
    {
      id: "paired",
      op: "inner_join",
      left: "base",
      right: "snap",
      on: ["person"],
      org_attribution: "left",
      right_prefix: "after_",
    },
    { ...count, from: "paired" },
  ]);
  // Each name reaches the one read it was copied from: p1 by hire band, p3 by snapshot band.
  assert.equal((await filtered(inner, band("高级"))).rows[0]?.n?.value, 1);
  assert.equal(
    (await filtered(inner, { column: "after_band", op: "eq", value: "高级" })).rows[0]?.n?.value,
    1,
  );
  assert.equal(
    (await filtered(inner, band("高级"), { column: "after_band", op: "eq", value: "专家" })).rows[0]
      ?.n?.value,
    1,
  );
});

test("a filter reaches every fact source of a composite metric or is refused", async () => {
  const fulfillment = (id: string, by: string[]) =>
    unit(id, [
      scan,
      { ...count, by },
      { id: "plan", op: "scan", source: "quota", time: "at(clock)" },
      { id: "target", op: "select", from: "plan", cols: ["org", "planned"] },
      {
        id: "paired",
        op: "left_join",
        left: "counts",
        right: "target",
        on: ["org"],
        org_attribution: "left",
      },
      { id: "rate", op: "derive", from: "paired", cols: { filled: { expr: "n / planned" } } },
    ]);
  const byOrg = fulfillment("fulfillment", ["org"]);
  const cells = (r: Awaited<ReturnType<typeof filtered>>) =>
    r.rows.map((x) => [x.org?.value, x.n?.value, x.planned?.value]);
  // Both sources hold `org`, so both are narrowed before aggregation.
  const shared = await filtered(byOrg, { column: "org", op: "eq", value: "A" });
  assert.deepEqual(cells(shared), [["A", 2, 5]]);
  assert.deepEqual(filtersOf(shared), { rows: ["组织 = A"], cells: [] });
  // The plan has no `band`: filtering the hires alone would compare 高级 hires with every seat.
  await assert.rejects(
    filtered(byOrg, band("高级")),
    /REFERENCE_UNKNOWN.*多个事实来源合成.*「编制计划」.*band/,
  );
  // Once `band` is an output dimension the same filter is an exact slice of published rows.
  const byBand = fulfillment("fulfillment_by_band", ["org", "band"]);
  const sliced = await filtered(byBand, band("高级"));
  assert.deepEqual(cells(sliced), [["A", 2, 5]]);
  assert.deepEqual(filtersOf(sliced), { rows: [], cells: ["职级 = 高级"] });
});

test("a lookup sharing its prefix with the population keeps reading unfiltered rows", async () => {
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

const rehires = { id: "base", op: "scan", source: "rehires", time: "all_history" };
const latest = {
  id: "latest",
  op: "dedupe",
  from: "base",
  by: ["person"],
  order: ["dt desc"],
  keep: "first",
};
const people = (r: Awaited<ReturnType<typeof filtered>>) => r.rows[0]?.n?.value ?? 0;

test("a filter never reaches below the dedupe or window that decided the filtered value", async () => {
  // r1 was 初级 in January and rehired as 高级 in October, so the January row must stay replaced.
  const current = unit("current_band", [rehires, latest, { ...count, from: "latest" }]);
  assert.equal(people(await filtered(current, band("初级"))), 1);
  assert.equal(people(await filtered(current, band("高级"))), 1);
  assert.equal(
    people(await filtered(current, band("初级"), { column: "score", op: "eq", value: 1 })),
    0,
  );
  // A partition column selects whole partitions, on either side of the dedupe.
  const perOrg = unit("per_org", [
    rehires,
    { ...latest, by: ["person", "org"] },
    { ...count, from: "latest" },
  ]);
  const org = (value: string): ViewFilter => ({ column: "org", op: "eq", value });
  assert.equal(people(await filtered(perOrg, org("A"))), 2);
  assert.equal(people(await filtered(current, org("A"))), 1);
  // The rank of a row is settled among all rows of its partition before any is filtered out.
  const ranked = unit("ranked", [
    rehires,
    {
      id: "nth",
      op: "window",
      from: "base",
      by: ["person"],
      order: ["dt asc"],
      functions: { stint: { fn: "row_number" } },
    },
    { id: "second", op: "filter", from: "nth", where: "stint = 2" },
    { ...count, from: "second" },
  ]);
  assert.equal(people(await filtered(ranked, band("高级"))), 1);
  assert.equal(people(await filtered(ranked, band("初级"))), 0);
  // Projected away after the dedupe the column still anchors there; before it, nothing can filter.
  const slim = { id: "slim", op: "select", cols: ["person", "dt"] };
  const after = unit("slim_after", [
    rehires,
    latest,
    { ...slim, from: "latest" },
    { ...count, from: "slim" },
  ]);
  assert.equal(people(await filtered(after, band("初级"))), 1);
  const before = unit("slim_before", [
    rehires,
    { ...slim, from: "base" },
    { ...latest, from: "slim" },
    { ...count, from: "latest" },
  ]);
  await assert.rejects(filtered(before, band("初级")), /REFERENCE_UNKNOWN.*band.*确定统计对象/);
});

test("populations sharing a read are each narrowed at their own anchor", async () => {
  // Both counts read `base`; only one of them deduplicates it first.
  const metric = unit("stints_per_person", [
    rehires,
    latest,
    { ...count, id: "stints", measures: { stints: { op: "count" } } },
    { ...count, id: "heads", from: "latest", measures: { heads: { op: "count" } } },
    { id: "both", op: "left_join", left: "stints", right: "heads", on: [] },
  ]);
  const row = (await filtered(metric, band("初级"))).rows[0]!;
  assert.deepEqual([row.stints?.value, row.heads?.value], [2, 1]);
});

test("a cohort column derived under a source column's name slices the output", async () => {
  const tier = "CASE WHEN band = '高级' THEN '资深' ELSE '其他' END";
  const relabelled = unit("relabelled", [
    scan,
    { ...count, by: ["org", "band"] },
    { id: "tiers", op: "derive", from: "counts", cols: { tier: { expr: tier } } },
    { id: "out", op: "select", from: "tiers", cols: ["org", "tier as band", "n"] },
  ]);
  const kept = await filtered(relabelled, band("资深"));
  assert.deepEqual(
    kept.rows.map((r) => [r.org?.value, r.band?.value, r.n?.value]),
    [["A", "资深", 2]],
  );
  assert.deepEqual(filtersOf(kept), {
    rows: [],
    cells: ["［职级 = 高级 时取 资深；否则取 其他］ = 资深"],
  });
  // The same holds for facts that are already aggregated when they are read.
  const planned = unit("planned_by_size", [
    { id: "plan", op: "scan", source: "quota", time: "at(clock)" },
    {
      id: "sized",
      op: "derive",
      from: "plan",
      cols: { size: { expr: "CASE WHEN planned > 4 THEN '大' ELSE '小' END" } },
    },
    { id: "named", op: "select", from: "sized", cols: ["size as org", "planned"] },
    {
      id: "seats",
      op: "aggregate",
      from: "named",
      by: ["org"],
      measures: { seats: { op: "sum", column: "planned" } },
    },
  ]);
  const large = await filtered(planned, { column: "org", op: "eq", value: "大" });
  assert.deepEqual(
    large.rows.map((r) => r.seats?.value),
    [5],
  );
});

test("a share keeps its denominator when the output is sliced", async () => {
  const byBand = { ...count, by: ["org", "band"] };
  const windowed = unit("share_of_all", [
    scan,
    byBand,
    {
      id: "totals",
      op: "window",
      from: "counts",
      by: [],
      order: [],
      functions: { total: { fn: "sum", column: "n" } },
    },
    { id: "out", op: "derive", from: "totals", cols: { share: { expr: "n / total" } } },
  ]);
  const joined = unit("share_of_org", [
    scan,
    byBand,
    { ...count, id: "orgs", by: ["org"], measures: { total: { op: "count" } } },
    { id: "pair", op: "left_join", left: "counts", right: "orgs", on: ["org"] },
    { id: "out", op: "derive", from: "pair", cols: { share: { expr: "n / total" } } },
  ]);
  const share = async (m: AnalysisUnit, f: ViewFilter) =>
    (await filtered(m, f)).rows.map((r) => r.share?.value);
  assert.deepEqual(await share(windowed, band("初级")), [0.25]);
  assert.deepEqual(await share(joined, band("初级")), [0.5]);
  // Narrowing the people behind both sides is still a population filter.
  assert.deepEqual(await share(joined, { column: "score", op: "eq", value: 1 }), [1]);
});

test("an inner join counts through the reads of both sides", () => {
  const checked = typeCheck({
    ...ctx,
    unit: unit("inner_reads", [
      scan,
      snap,
      {
        id: "paired",
        op: "inner_join",
        left: "base",
        right: "snap",
        on: ["person"],
        org_attribution: "left",
        right_prefix: "after_",
      },
      { ...count, from: "paired" },
    ]),
  });
  if (!checked.ok) assert.fail(JSON.stringify(checked.diagnostics));
  const [population, ...others] = checked.checked.output.population;
  assert.deepEqual(others, []);
  assert.deepEqual(population?.reads, ["base", "snap"]);
  assert.deepEqual(originsOf(population!, "band"), [{ node: "base", column: "band" }]);
  assert.deepEqual(originsOf(population!, "after_band"), [{ node: "snap", column: "band" }]);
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
      functions: { rk: { fn: "rank" } },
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
  const reading = metricReading(r);
  const words = { labels: resolveLeafLabels(undefined, reading) };
  const { where, rows } = reading.figures["counts.kept"]!;
  assert.equal(termText(where!, words), "期末等级 非空");
  assert.deepEqual(
    reading.rows[rows]!.steps.map((step) => formatRowStep(step, words)),
    [
      "读取「入职记录」全历史",
      "逐行计算「按组织分组、按得分降序排列的排名」",
      "对照「存续登记」核对是否仍在职（按成员编号匹配）",
    ],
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

test("a filter value is read as a day beside a date and as text beside text", async () => {
  const metric = unit("roster", [
    { ...scan, source: "ladder" },
    { ...count, by: ["org"] },
  ]);
  const day = "2026-08-01";
  const cases: [ViewFilter, number][] = [
    [{ column: "dt", op: "eq", value: day }, 3],
    [{ column: "dt", op: "in", values: [day, "2026-07-01"] }, 3],
    [{ column: "dt", op: "not_in", values: [day] }, 0],
    [{ column: "dt", op: "gte", value: `${day} 08:00:00` }, 0],
    [{ column: "batch", op: "eq", value: day }, 3],
    [{ column: "batch", op: "in", values: [day] }, 3],
  ];
  for (const [f, n] of cases) {
    const view = composeView({
      ...ctx,
      view: {
        id: "report",
        title: "报告",
        space: "personal",
        metrics: [{ unit_id: metric.id }],
        filters: [f],
      },
    });
    // The published text of the composed unit means the same as the unit that ran.
    for (const u of [view.unit, compileHybridUnit(formatHybridUnit(view.unit))]) {
      const res = await executeUnit({ ...ctx, ...view, unit: u });
      if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
      assert.equal(res.result.rows.length, n, JSON.stringify(f));
    }
  }
});

test("declared values order every sort, ranking and dedupe; NULL is last", async () => {
  const byBand = { ...count, by: ["band"] };
  const run = async (steps: unknown[], at: ClockSpec = clock) => {
    const metric = compileHybridUnit({ id: "ordering", steps });
    const res = await executeUnit({ ...ctx, clock: at, unit: metric });
    if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
    return res.result.rows;
  };
  const bands = async (steps: unknown[]) => (await run(steps)).map((r) => r.band?.value);
  const sorted = (order: string, limit?: number) => ({
    id: "sorted",
    op: "sort_limit",
    from: "counts",
    order: [order],
    ...(limit && { limit }),
  });
  const rising = ["初级", "中级", "高级", "专家", "管理"];
  assert.deepEqual(await bands([roster, byBand]), [...rising, null]);
  assert.deepEqual(await bands([roster, byBand, sorted("band desc")]), [
    ...rising.toReversed(),
    null,
  ]);
  assert.deepEqual(await bands([roster, byBand, sorted("band desc", 2)]), ["管理", "专家"]);
  const top = (keep: string, order: string) => [
    roster,
    { ...count, id: "org_bands", by: ["org", "band"] },
    { id: "top", op: "dedupe", from: "org_bands", by: ["org"], order: [order], keep },
    { ...byBand, from: "top" },
  ];
  for (const steps of [top("first", "band desc"), top("last", "band asc")])
    assert.deepEqual(await bands(steps), ["高级", "专家", "管理"]);
  const ranked = await run([
    roster,
    byBand,
    {
      id: "ranked",
      op: "window",
      from: "counts",
      by: [],
      order: ["band asc"],
      functions: { nth: { fn: "row_number" }, first: { fn: "first_value", column: "band" } },
    },
  ]);
  assert.deepEqual(
    ranked.map((r) => [r.nth?.value, r.first?.value]),
    [1, 2, 3, 4, 5, 6].map((nth) => [nth, "初级"]),
  );
});

const roster = { ...scan, source: "ladder" };
const ladder = (id: string, steps: unknown[], extra: object = {}) =>
  compileHybridUnit({ id, steps: [roster, ...steps], ...extra });
async function ladderRows(steps: unknown[], extra: object = {}, params?: Record<string, unknown>) {
  const res = await executeUnit({ ...ctx, unit: ladder("ladder_case", steps, extra), params });
  if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
  return res.result.rows.map((r) =>
    Object.fromEntries(Object.entries(r).map(([k, c]) => [k, c.value])),
  );
}
function ladderCodes(steps: unknown[], extra: object = {}, params?: Record<string, unknown>) {
  const res = typeCheck({ ...ctx, unit: ladder("ladder_case", steps, extra), params });
  return res.ok ? [] : res.diagnostics.map((d) => `${d.code}@${d.node_id}`);
}

test("an ordered column compares by declared position against its values, in either direction", async () => {
  const floor = { params: [{ name: "floor", type: "string", title: "起始职级", default: "专家" }] };
  const kept = async (where: string, extra?: object, params?: Record<string, unknown>) => {
    const steps = [
      { id: "kept", op: "filter", from: "base", where },
      { ...count, from: "kept", by: ["band"] },
    ];
    return (await ladderRows(steps, extra, params)).map((r) => r.band);
  };
  // As text 专家 sorts before 中级 and 管理 after 高级; the declared order is the only one.
  assert.deepEqual(await kept("band >= '中级'"), ["中级", "高级", "专家", "管理"]);
  assert.deepEqual(await kept("band > '初级'"), ["中级", "高级", "专家", "管理"]);
  assert.deepEqual(await kept("band < '高级'"), ["初级", "中级"]);
  assert.deepEqual(await kept("band <= '高级'"), ["初级", "中级", "高级"]);
  assert.deepEqual(await kept("'中级' <= band"), ["中级", "高级", "专家", "管理"]);
  assert.deepEqual(await kept("'高级' > band"), ["初级", "中级"]);
  assert.deepEqual(await kept("band >= param(floor)", floor), ["专家", "管理"]);
  assert.deepEqual(await kept("band >= param(floor)", floor, { floor: "高级" }), [
    "高级",
    "专家",
    "管理",
  ]);
  assert.deepEqual(await kept("param(floor) > band", floor), ["初级", "中级", "高级"]);

  const where = (text: string) => [
    { id: "kept", op: "filter", from: "base", where: text },
    { ...count, from: "kept" },
  ];
  for (const text of ["band >= '顾问'", "'顾问' < band"])
    assert.deepEqual(ladderCodes(where(text)), ["DOMAIN_VIOLATION@kept"], text);
  assert.deepEqual(ladderCodes(where("band >= param(floor)"), floor, { floor: "顾问" }), [
    "DOMAIN_VIOLATION@kept",
  ]);
  // No other text has a place in the order, and a value worked out of the column has lost its own.
  for (const text of [
    "band > org",
    "band > coalesce(band, '初级')",
    "coalesce(band, '初级') > '中级'",
  ])
    assert.deepEqual(ladderCodes(where(text)), ["TYPE_MISMATCH@kept"], text);

  const metric = unit("ladder_bands", [roster, { ...count, by: ["band"] }]);
  const view = (value: string) =>
    composeView({
      ...ctx,
      view: {
        id: "report",
        title: "报告",
        space: "personal",
        metrics: [{ unit_id: metric.id }],
        filters: [{ column: "band", op: "gte", value }],
      },
    });
  const seen = await executeUnit({ ...ctx, ...view("高级") });
  if (!seen.ok) assert.fail(JSON.stringify(seen.diagnostics));
  assert.deepEqual(
    seen.result.rows.map((r) => r.band?.value),
    ["高级", "专家", "管理"],
  );
  assert.throws(() => view("顾问"), /DOMAIN_VIOLATION/);
});

test("min and max of an ordered column are its declared extremes and stay ordered downstream", async () => {
  const extremes = {
    ...count,
    by: ["org"],
    measures: {
      top: { op: "max", column: "band" },
      low: { op: "min", column: "band" },
      junior: { op: "max", column: "band", where: "band < '专家'" },
    },
  };
  assert.deepEqual(await ladderRows([extremes]), [
    { org: "A", top: "专家", low: "初级", junior: "中级" },
    { org: "B", top: "管理", low: "初级", junior: "初级" },
    { org: "C", top: "高级", low: "高级", junior: "高级" },
  ]);
  const orgs = async (...steps: unknown[]) =>
    (await ladderRows([extremes, ...steps])).map((r) => r.org);
  const sorted = { id: "sorted", op: "sort_limit", from: "counts", order: ["top desc"], limit: 3 };
  assert.deepEqual(await orgs(sorted), ["B", "A", "C"]);
  assert.deepEqual(
    await orgs({ id: "senior", op: "filter", from: "counts", where: "top >= '专家'" }),
    ["A", "B"],
  );
  // Two columns of one declared order compare by it.
  assert.deepEqual(await orgs({ id: "spread", op: "filter", from: "counts", where: "low < top" }), [
    "A",
    "B",
  ]);

  const byBand = { ...count, by: ["org", "band"] };
  const window = {
    id: "ranged",
    op: "window",
    from: "counts",
    by: ["org"],
    order: [],
    functions: { top: { fn: "max", column: "band" }, low: { fn: "min", column: "band" } },
  };
  const ranged = await ladderRows([byBand, window]);
  assert.deepEqual(
    ranged.map((r) => [r.org, r.band, r.low, r.top]),
    [
      ["A", "初级", "初级", "专家"],
      ["A", "中级", "初级", "专家"],
      ["A", "专家", "初级", "专家"],
      ["B", "初级", "初级", "管理"],
      ["B", "管理", "初级", "管理"],
      ["B", null, "初级", "管理"],
      ["C", "高级", "高级", "高级"],
    ],
  );
  const below = { id: "below", op: "filter", from: "ranged", where: "band < top" };
  assert.deepEqual(
    (await ladderRows([byBand, window, below])).map((r) => `${r.org}${r.band}`),
    ["A初级", "A中级", "B初级"],
  );
});

test("values of differing declared orders never merge into one column", () => {
  const other = { id: "other", op: "scan", source: "hires", time: "all_history" };
  const bands = (id: string, from: string) => ({ id, op: "select", from, cols: ["org", "band"] });
  const merged = { id: "merged", op: "union", inputs: ["ours", "theirs"], mode: "all" };
  assert.deepEqual(ladderCodes([other, bands("ours", "base"), bands("theirs", "other"), merged]), [
    "TYPE_MISMATCH@merged",
  ]);
  assert.deepEqual(ladderCodes([bands("ours", "base"), bands("theirs", "base"), merged]), []);
  const counted = (id: string, from: string, n: string) => ({
    ...count,
    id,
    from,
    by: ["band"],
    measures: { [n]: { op: "count" } },
  });
  const both = { id: "both", op: "full_join", left: "ours", right: "theirs", on: ["band"] };
  assert.deepEqual(
    ladderCodes([other, counted("ours", "base", "a"), counted("theirs", "other", "b"), both]),
    ["TYPE_MISMATCH@both"],
  );
  assert.deepEqual(
    ladderCodes([counted("ours", "base", "a"), counted("theirs", "base", "b"), both]),
    [],
  );
});

test("a sort on the observation point is the published order", async () => {
  const metric = (order: string[]) =>
    compileHybridUnit({
      id: "clock_order",
      steps: [
        { ...scan, source: "ladder", time: "during(start_of_year(clock), clock)" },
        { ...count, by: ["org"] },
        { id: "sorted", op: "sort_limit", from: "counts", order },
        { id: "out", op: "select", from: "sorted", cols: ["org as unit", "n"] },
      ],
    });
  const rows = async (order: string[]) => {
    const series: ClockSpec = { kind: "series", points: ["2026-08", "2026-09"] };
    const published = { ...manifest, watermarks: { ...manifest.watermarks, ladder: "2026-09" } };
    const res = await executeUnit({
      ...ctx,
      manifest: published,
      clock: series,
      unit: metric(order),
    });
    if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
    return res.result.rows.map(
      (r) => `${String(r.__clock_label?.value).slice(-1)}${r.unit?.value}`,
    );
  };
  assert.deepEqual(await rows(["org desc"]), ["8C", "8B", "8A", "9C", "9B", "9A"]);
  assert.deepEqual(await rows(["__clock_label desc", "org asc"]), [
    ...["9A", "9B", "9C"],
    ...["8A", "8B", "8C"],
  ]);
  assert.deepEqual(await rows(["org asc", "__clock_label desc"]), [
    ...["9A", "8A"],
    ...["9B", "8B"],
    ...["9C", "8C"],
  ]);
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

test("a renamed output dimension still filters its source column and titled local measures expand", async () => {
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
  assert.deepEqual(filtersOf(r), { rows: ["组织 = B"], cells: [] });
  const reading = metricReading(r);
  const { measures, figures } = reading;
  const labels = resolveLeafLabels(measures[0], reading);
  assert.equal(termText(measures[0]!.formula, { labels }), "已评估 ÷ 总量");
  assert.deepEqual(
    Object.values(figures).map((f) => aggregateText(f, { labels })),
    ["统计得分不为空的记录数", "统计记录数"],
  );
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
