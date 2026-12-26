import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { defineCatalog } from "../src/engine/catalog.ts";
import { compileGraph } from "../src/engine/compiler.ts";
import { executeUnit, stampPhysicalTypes } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import type { AnalysisViewer, ViewerContext } from "../src/engine/types.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import { KernelError } from "../src/protocol/types.ts";
import { VIEWERS } from "./fixture.ts";

const ROWS = 240;
const instance = await DuckDBInstance.create(":memory:");
after(() => instance.closeSync());
const conn = await instance.connect();
try {
  // The same rows in opposite physical orders: forty rows of a group share each day.
  for (const [table, direction] of [
    ["forward", "ASC"],
    ["backward", "DESC"],
  ])
    await conn.run(`CREATE TABLE ${table} AS
      SELECT printf('G%d', n % 3) AS org, printf('p%03d', n) AS person,
        DATE '2026-09-01' + CAST((n // 3) % 2 AS INTEGER) AS dt,
        printf('c%03d', (n * 77) % ${ROWS}) AS code, CAST(n AS DOUBLE) AS pay,
        printf('x%03d', (${ROWS} - n)) AS extra
      FROM range(${ROWS}) t(n) ORDER BY n ${direction}`);

  // Same-person same-day events with opposite code/pay ordering (reproduces Astra P1 #1).
  await conn.run(`CREATE TABLE astra_fwd AS SELECT * FROM (VALUES
    ('OrgA', 'e1', DATE '2026-09-01', 'Z', 10.0, 'tag_1'),
    ('OrgA', 'e1', DATE '2026-09-01', 'A', 20.0, 'tag_2'),
    ('OrgA', 'e2', DATE '2026-09-02', 'M', 30.0, 'tag_3'),
    ('OrgB', 'e3', DATE '2026-09-01', 'B', 40.0, 'tag_4')
  ) t(org, person, dt, code, pay, extra)`);
  await conn.run(`CREATE TABLE astra_rev AS SELECT * FROM (VALUES
    ('OrgB', 'e3', DATE '2026-09-01', 'B', 40.0, 'tag_4'),
    ('OrgA', 'e2', DATE '2026-09-02', 'M', 30.0, 'tag_3'),
    ('OrgA', 'e1', DATE '2026-09-01', 'A', 20.0, 'tag_2'),
    ('OrgA', 'e1', DATE '2026-09-01', 'Z', 10.0, 'tag_1')
  ) t(org, person, dt, code, pay, extra)`);

  // Protected k=5 survey + unprotected org aggregate for union(distinct) flag folding.
  await conn.run(`CREATE TABLE k_survey AS SELECT * FROM (VALUES
    ('OrgA', 'D10', 'r1', 5.0, DATE '2026-09-01'),
    ('OrgA', 'D10', 'r2', 4.0, DATE '2026-09-01'),
    ('OrgA', 'D10', 'r3', 5.0, DATE '2026-09-01'),
    ('OrgA', 'D10', 'r4', 4.0, DATE '2026-09-01'),
    ('OrgA', 'D10', 'r5', 5.0, DATE '2026-09-01'),
    ('OrgA', 'D12', 'r6', 3.0, DATE '2026-09-01'),
    ('OrgA', 'D12', 'r7', 2.0, DATE '2026-09-01')
  ) t(org, dept, resp, score, dt)`);
  await conn.run(`CREATE TABLE open_bench AS SELECT * FROM (VALUES
    ('OrgA', 'D10', 4.6, DATE '2026-09-01'),
    ('OrgA', 'D12', NULL::DOUBLE, DATE '2026-09-01')
  ) t(org, dept, avg_score, dt)`);

  // Astra P1 #1: org_aggregate tied rows with org_columns=[org] and unique_keys=[[code]].
  await conn.run(`CREATE TABLE org_agg_tied AS SELECT * FROM (VALUES
    ('OrgA', DATE '2026-09-01', 'Z', 1.0),
    ('OrgB', DATE '2026-09-01', 'Y', 1.0)
  ) t(org, dt, code, pay)`);

  // Two auxiliary non-structural unique keys across two periods.
  await conn.run(`CREATE TABLE org_agg_dual AS SELECT * FROM (VALUES
    ('OrgA', DATE '2026-08-01', 'Z', 'A', 1.0),
    ('OrgA', DATE '2026-09-01', 'A', 'Z', 1.0)
  ) t(org, dt, code_a, code_b, pay)`);

  // Astra P1 #3: real DOUBLE vs BIGINT lossy equality (9007199254740992.0 = 9007199254740993).
  await conn.run(`CREATE TABLE left_dbl AS SELECT * FROM (VALUES
    (1::BIGINT, 'OrgA', DATE '2026-09-01', 9007199254740992::DOUBLE)
  ) t(lid, org, dt, code)`);
  await conn.run(`CREATE TABLE right_i64 AS SELECT * FROM (VALUES
    (1::BIGINT, 'OrgA', DATE '2026-09-01', 9007199254740992::BIGINT, 10.0),
    (1::BIGINT, 'OrgA', DATE '2026-09-01', 9007199254740993::BIGINT, 20.0)
  ) t(lid, org, dt, code, pay)`);

  // Astra P1 #4: entity_survival source for explicit_columns reset verification.
  await conn.run(`CREATE TABLE surv_tbl AS SELECT * FROM (VALUES
    ('e1', DATE '2026-09-01', TRUE),
    ('e2', DATE '2026-09-01', TRUE),
    ('e3', DATE '2026-09-01', FALSE)
  ) t(person, dt, is_active)`);
} finally {
  conn.closeSync();
}

const source = (id: string, unique_keys: string[][] = [["code"]]) => ({
  id,
  title: id,
  role: "entity_event" as const,
  table_ref: id,
  privacy_tier: "governed_business" as const,
  entity: "participant",
  time_column: "dt",
  time_grain: "day" as const,
  ...(unique_keys.length && { unique_keys }),
  org_scope: { org_column: "org", context_label: "归属组织" },
  columns: {
    dt: { scalar: "date" as const, title: "日期" },
    org: { scalar: "string" as const, title: "组织" },
    person: {
      scalar: "string" as const,
      title: "成员编号",
      identity: { class: "entity_key" as const, entity: "participant", person_entity: true },
    },
    code: { scalar: "string" as const, title: "单号" },
    pay: { scalar: "number" as const, title: "金额" },
    extra: { scalar: "string" as const, title: "附加标签" },
  },
});

const catalog = defineCatalog({
  sources: {
    forward: source("forward"),
    backward: source("backward"),
    unkeyed: { ...source("unkeyed", []), table_ref: "forward" },
    astra_fwd: source("astra_fwd", [["person", "dt", "code"]]),
    astra_rev: source("astra_rev", [["person", "dt", "code"]]),
    k_survey: {
      id: "k_survey",
      title: "调研",
      role: "anonymous_survey",
      table_ref: "k_survey",
      privacy_tier: "strict_anonymous",
      time_column: "dt",
      time_grain: "wave",
      org_scope: { org_column: "org", dept_id_column: "dept", context_label: "调研组织" },
      safe_slice_dimensions: ["org", "dept"],
      k_anonymity: 5,
      columns: {
        dt: { scalar: "date", title: "波次" },
        org: { scalar: "string", title: "组织" },
        dept: { scalar: "string", title: "部门" },
        resp: {
          scalar: "string",
          title: "答卷",
          identity: { entity: "survey_resp", class: "anonymous_key" },
        },
        score: { scalar: "number", title: "得分", quantity: "attribute" },
      },
    },
    open_bench: {
      id: "open_bench",
      title: "基准值",
      role: "org_aggregate",
      table_ref: "open_bench",
      privacy_tier: "governed_business",
      time_column: "dt",
      time_grain: "month",
      org_scope: { org_column: "org", dept_id_column: "dept", context_label: "组织" },
      columns: {
        dt: { scalar: "date", title: "月份" },
        org: { scalar: "string", title: "组织" },
        dept: { scalar: "string", title: "部门" },
        avg_score: { scalar: "number", title: "均值", quantity: "attribute" },
      },
    },
    org_agg_tied: {
      id: "org_agg_tied",
      title: "组织薪酬并列样例",
      role: "org_aggregate",
      table_ref: "org_agg_tied",
      privacy_tier: "governed_business",
      time_column: "dt",
      time_grain: "month",
      unique_keys: [["org", "dt"], ["code"]],
      org_scope: { org_column: "org", context_label: "组织" },
      columns: {
        dt: { scalar: "date", title: "月份" },
        org: { scalar: "string", title: "组织" },
        code: { scalar: "string", title: "编码" },
        pay: { scalar: "number", title: "薪酬", quantity: "attribute" },
      },
    },
    org_agg_dual: {
      id: "org_agg_dual",
      title: "双唯一键组织样例",
      role: "org_aggregate",
      table_ref: "org_agg_dual",
      privacy_tier: "governed_business",
      time_column: "dt",
      time_grain: "month",
      unique_keys: [["code_a"], ["code_b"]],
      org_scope: { org_column: "org", context_label: "组织" },
      columns: {
        dt: { scalar: "date", title: "月份" },
        org: { scalar: "string", title: "组织" },
        code_a: { scalar: "string", title: "编码A" },
        code_b: { scalar: "string", title: "编码B" },
        pay: { scalar: "number", title: "薪酬", quantity: "attribute" },
      },
    },
    left_dbl: {
      id: "left_dbl",
      title: "浮点键左表",
      role: "org_aggregate",
      table_ref: "left_dbl",
      privacy_tier: "governed_business",
      time_column: "dt",
      time_grain: "month",
      unique_keys: [["lid"]],
      org_scope: { org_column: "org", context_label: "组织" },
      columns: {
        dt: { scalar: "date", title: "月份" },
        org: { scalar: "string", title: "组织" },
        lid: { scalar: "number", title: "左主键" },
        code: { scalar: "number", title: "浮点编码" },
      },
    },
    right_i64: {
      id: "right_i64",
      title: "大整数键右表",
      role: "org_aggregate",
      table_ref: "right_i64",
      privacy_tier: "governed_business",
      time_column: "dt",
      time_grain: "month",
      unique_keys: [["code"]],
      org_scope: { org_column: "org", context_label: "组织" },
      columns: {
        dt: { scalar: "date", title: "月份" },
        org: { scalar: "string", title: "组织" },
        lid: { scalar: "number", title: "左主键" },
        code: { scalar: "number", title: "整数编码" },
        pay: { scalar: "number", title: "金额" },
      },
    },
    surv_tbl: {
      id: "surv_tbl",
      title: "存续流",
      role: "entity_survival",
      table_ref: "surv_tbl",
      privacy_tier: "governed_business",
      entity: "participant",
      time_column: "dt",
      time_grain: "month",
      columns: {
        dt: { scalar: "date", title: "月份" },
        person: {
          scalar: "string",
          title: "成员编号",
          identity: { class: "entity_key", entity: "participant", person_entity: true },
        },
        is_active: { scalar: "boolean", title: "是否在职" },
      },
    },
  },
});

const stampedCatalog = await stampPhysicalTypes(instance, catalog);

const manifest = {
  vintage: "v1",
  published_at: "2026-09-30",
  watermarks: {
    forward: "2026-09-30",
    backward: "2026-09-30",
    unkeyed: "2026-09-30",
    astra_fwd: "2026-09-30",
    astra_rev: "2026-09-30",
    k_survey: "2026-09-30",
    open_bench: "2026-09",
    org_agg_tied: "2026-09",
    org_agg_dual: "2026-09",
    left_dbl: "2026-09",
    right_i64: "2026-09",
    surv_tbl: "2026-09",
  },
};
const clock: ClockSpec = { kind: "point", at: "2026-09" };

const unitOver = (table: string, step: object, cols: string[]) =>
  compileHybridUnit({
    id: "tied",
    steps: [
      { id: "base", op: "scan", source: table, time: "all_history" },
      { id: "x", from: "base", ...step },
      { id: "out", op: "select", from: "x", cols },
    ],
  });

const checkUnit = (
  unit: ReturnType<typeof compileHybridUnit>,
  viewer: ViewerContext = VIEWERS.all,
) =>
  typeCheck({
    unit,
    catalog,
    registry: new UnitRegistry(),
    viewer,
    clock,
    manifest,
  });

async function rows(
  table: string,
  step: object,
  cols: string[],
  viewer: ViewerContext = VIEWERS.all,
) {
  const res = await executeUnit({
    instance,
    unit: unitOver(table, step, cols),
    catalog,
    manifest,
    clock,
    registry: new UnitRegistry(),
    viewer,
  });
  if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
  return res.result.rows
    .map((row) => cols.map((c) => row[c.split(" as ").at(-1)!]!.value))
    .sort((a, b) => (String(a) < String(b) ? -1 : 1));
}

/** The result over the rows in either physical order, which must be one and the same. */
async function settled(step: object, cols: string[]) {
  const forward = await rows("forward", step, cols);
  assert.deepEqual(await rows("backward", step, cols), forward);
  return forward;
}

test("去重覆盖唯一键时与物理顺序无关，未覆盖唯一键时被静态拒绝", async () => {
  const rejected = checkUnit(
    unitOver("forward", { op: "dedupe", by: ["org"], order: ["dt desc"], keep: "first" }, [
      "org",
      "dt",
      "code",
    ]),
  );
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.equal(rejected.diagnostics[0]?.code, "GRAPH_INVALID");
    assert.match(rejected.diagnostics[0]!.message, /无法唯一确定每组内保留哪一行/);
  }
  const unkeyed = checkUnit(
    unitOver("unkeyed", { op: "dedupe", by: ["org"], order: ["dt desc", "code asc"] }, [
      "org",
      "dt",
      "code",
    ]),
  );
  assert.equal(unkeyed.ok, false);
  if (!unkeyed.ok) assert.equal(unkeyed.diagnostics[0]?.code, "GRAPH_INVALID");

  // With explicit unique key in order_by, forward and backward physical orders produce identical rows.
  for (const [keep, day, pick] of [
    ["first", "2026-09-02", (codes: string[]) => codes.toSorted()[0]],
    ["last", "2026-09-01", (codes: string[]) => codes.toSorted().at(-1)],
  ] as const) {
    const kept = await settled(
      { op: "dedupe", by: ["org"], order: ["dt desc", "code asc"], keep },
      ["org", "dt", "code"],
    );
    assert.deepEqual(
      kept.map(([org, dt]) => [org, dt]),
      ["G0", "G1", "G2"].map((org) => [org, day]),
    );
    const all = await rows("forward", { op: "filter", where: "code IS NOT NULL" }, [
      "org",
      "dt",
      "code",
    ]);
    for (const [org, dt, code] of kept) {
      const tied = all.filter((r) => r[0] === org && r[1] === dt).map((r) => String(r[2]));
      assert.equal(tied.length, ROWS / 6);
      assert.equal(code, pick(tied));
    }
  }
});

test("逐行敏感窗口覆盖唯一键时与物理顺序无关，未覆盖时静态拒绝；混用 rank 时提示拆分", async () => {
  const functions = {
    nth: { fn: "row_number" },
    before: { fn: "lag", column: "code" },
    after: { fn: "lead", column: "code", offset: 2 },
    head: { fn: "first_value", column: "code" },
    tail: { fn: "last_value", column: "code" },
    latest: { fn: "last_value", column: "code", frame: "running" },
    so_far: { fn: "count", frame: "running" },
    lowest: { fn: "min", column: "code", frame: "running" },
  };
  for (const order of [
    ["dt", "code"],
    ["dt desc", "code asc"],
  ]) {
    const step = { op: "window", by: ["org"], order, functions };
    const read = await settled(step, ["org", "code", ...Object.keys(functions)]);
    assert.equal(read.length, ROWS);
    for (const [, code, nth, , , , , latest, soFar] of read)
      assert.deepEqual([latest, soFar], [code, nth]);
  }

  // Omitting `code` fails statically for every row-sensitive function.
  for (const [name, fn] of Object.entries({
    rn: { fn: "row_number" },
    prev: { fn: "lag", column: "code" },
    next: { fn: "lead", column: "code" },
    head: { fn: "first_value", column: "code" },
    tail: { fn: "last_value", column: "code" },
    running_count: { fn: "count", frame: "running" },
    running_sum: { fn: "sum", column: "pay", frame: "running" },
    running_avg: { fn: "avg", column: "pay", frame: "running" },
    running_min: { fn: "min", column: "code", frame: "running" },
    running_max: { fn: "max", column: "code", frame: "running" },
  })) {
    const res = checkUnit(
      unitOver("forward", { op: "window", by: ["org"], order: ["dt"], functions: { [name]: fn } }, [
        "org",
        name,
      ]),
    );
    assert.equal(res.ok, false, name);
    if (!res.ok) assert.equal(res.diagnostics[0]?.code, "GRAPH_INVALID", name);
  }

  // Mixing tie-preserving rank with row_number under non-unique order suggests splitting.
  const mixed = checkUnit(
    unitOver(
      "forward",
      {
        op: "window",
        by: ["org"],
        order: ["dt"],
        functions: { rk: { fn: "rank" }, rn: { fn: "row_number" } },
      },
      ["org", "rk", "rn"],
    ),
  );
  assert.equal(mixed.ok, false);
  if (!mixed.ok) {
    assert.equal(mixed.diagnostics[0]?.code, "GRAPH_INVALID");
    assert.match(mixed.diagnostics[0]!.suggestion, /拆分为两个 window 步骤/);
  }
});

test("并列的行名次相同，未指定范围或整分区累计无需唯一排序键", async () => {
  const functions = {
    place: { fn: "rank" },
    dense: { fn: "dense_rank" },
    framed: { fn: "rank", frame: "running" },
    through: { fn: "count" },
    whole: { fn: "sum", column: "pay", frame: "partition" },
  };
  const step = { op: "window", by: ["org"], order: ["dt"], functions };
  const read = await settled(step, ["dt", "place", "dense", "framed", "through"]);
  const tied = ROWS / 6;
  assert.deepEqual(
    [...new Set(read.map((r) => JSON.stringify(r)))].map((r) => JSON.parse(r)),
    [
      ["2026-09-01", 1, 1, 1, tied],
      ["2026-09-02", tied + 1, 2, tied + 1, tied * 2],
    ],
  );
});

test("由顺序决定结果的步骤必须写明排序，未定序的 running 帧同样被拒绝", () => {
  const codes = (step: object) => {
    const res = checkUnit(unitOver("forward", step, ["org"]));
    return res.ok ? [] : res.diagnostics.map((d) => `${d.code} ${d.message}`);
  };
  assert.deepEqual(codes({ op: "dedupe", by: ["org"], order: [] }), [
    "GRAPH_INVALID 去重（dedupe）需要 order_by",
  ]);
  for (const fn of ["first_value", "last_value"]) {
    const step = { op: "window", by: ["org"], functions: { v: { fn, column: "code" } } };
    assert.deepEqual(codes(step), [`GRAPH_INVALID 窗口函数「${fn}」需要 order_by`]);
    assert.deepEqual(codes({ ...step, order: ["dt", "code"] }), []);
  }
  const unorderedRunning = codes({
    op: "window",
    by: ["org"],
    order: [],
    functions: { v: { fn: "count", frame: "running" } },
  });
  assert.equal(unorderedRunning.length, 1);
  assert.match(unorderedRunning[0]!, /^GRAPH_INVALID 窗口函数（count）依赖逐行顺序/);
  // An aggregate over the whole partition needs no order.
  assert.deepEqual(
    codes({ op: "window", by: ["org"], functions: { v: { fn: "max", column: "code" } } }),
    [],
  );
});

test("Astra P1 #1 根除：物理顺序无关、投影无关与分组加总一致性", async () => {
  // Without `code` in order_by, dedupe is statically rejected rather than silently tie-breaking
  // by downstream accessed_sources.
  const ambiguous = compileHybridUnit({
    id: "ambiguous_dedupe",
    steps: [
      { id: "base", op: "scan", source: "astra_fwd", time: "all_history" },
      { id: "d", op: "dedupe", from: "base", by: ["person"], order: ["dt desc"] },
      {
        id: "m",
        op: "aggregate",
        from: "d",
        by: [],
        measures: { total: { op: "sum", column: "pay" } },
      },
    ],
  });
  const bad = checkUnit(ambiguous);
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.equal(bad.diagnostics[0]?.code, "GRAPH_INVALID");

  const runPay = async (
    table: "astra_fwd" | "astra_rev",
    by: string[],
    extraMeasures: Record<string, object> = {},
    viewer: ViewerContext = VIEWERS.all,
  ) => {
    const unit = compileHybridUnit({
      id: "astra_det",
      steps: [
        { id: "base", op: "scan", source: table, time: "all_history" },
        { id: "d", op: "dedupe", from: "base", by: ["person"], order: ["dt desc", "code asc"] },
        {
          id: "m",
          op: "aggregate",
          from: "d",
          by,
          measures: { total: { op: "sum", column: "pay" }, ...extraMeasures },
        },
      ],
    });
    const res = await executeUnit({
      instance,
      unit,
      catalog,
      manifest,
      clock,
      registry: new UnitRegistry(),
      viewer,
    });
    if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
    // Compiled dedupe ORDER BY must strictly follow explicit order_by (never pulling extra columns).
    const [, over] = /row_number\(\) OVER \((.*)\) = 1/.exec(res.result.sql)!;
    const orderCols = [...over!.split("ORDER BY")[1]!.matchAll(/i\."(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(orderCols, ["dt", "code"]);
    return res.result;
  };

  // e1 keeps code='A' (pay=20), e2 keeps pay=30, e3 keeps pay=40 -> exact total = 90.
  const overallFwd = await runPay("astra_fwd", []);
  const overallRev = await runPay("astra_rev", []);
  const byCodeFwd = await runPay("astra_fwd", ["code"]);
  const byCodeRev = await runPay("astra_rev", ["code"]);
  const withExtraMeasure = await runPay("astra_fwd", [], {
    tag_count: { op: "count", column: "extra" },
  });
  const byOrg = await runPay("astra_fwd", ["org"]);

  const sumOf = (r: Awaited<ReturnType<typeof runPay>>) =>
    r.rows.reduce((acc, row) => acc + Number(row.total!.value), 0);

  assert.equal(sumOf(overallFwd), 90);
  assert.equal(sumOf(overallRev), 90);
  assert.equal(sumOf(byCodeFwd), 90);
  assert.equal(sumOf(byCodeRev), 90);
  assert.equal(sumOf(withExtraMeasure), 90);
  assert.equal(sumOf(byOrg), 90);
});

test("授权扩展稳定（Non-Interference）：增加无关列授权不改变任何数值与排序 SQL", async () => {
  const minimal: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "minimal",
    org_clauses: [],
    sources: { astra_fwd: ["code", "pay"] },
  };
  const expanded: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "expanded",
    org_clauses: [],
    sources: { astra_fwd: ["code", "pay", "extra"] },
  };
  const unit = compileHybridUnit({
    id: "non_interference",
    steps: [
      { id: "base", op: "scan", source: "astra_fwd", time: "all_history" },
      {
        id: "w",
        op: "window",
        from: "base",
        by: ["person"],
        order: ["dt asc", "code asc"],
        functions: { running_pay: { fn: "sum", column: "pay", frame: "running" } },
      },
      { id: "d", op: "dedupe", from: "w", by: ["person"], order: ["dt desc", "code asc"] },
      {
        id: "m",
        op: "aggregate",
        from: "d",
        by: ["org"],
        measures: {
          total: { op: "sum", column: "pay" },
          peak: { op: "max", column: "running_pay" },
        },
      },
      { id: "top", op: "sort_limit", from: "m", order: ["total desc"], limit: 1 },
    ],
  });

  const runAs = async (viewer: AnalysisViewer) => {
    const res = await executeUnit({
      instance,
      unit,
      catalog,
      manifest,
      clock,
      registry: new UnitRegistry(),
      viewer,
    });
    if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
    return res.result;
  };

  const rMin = await runAs(minimal);
  const rExp = await runAs(expanded);
  assert.deepEqual(rExp.rows, rMin.rows);
  assert.deepEqual(rExp.checked.accessed_sources, rMin.checked.accessed_sources);
  const orderClauses = (sql: string) => [...sql.matchAll(/ORDER BY [^)]+/g)].map((m) => m[0]);
  assert.deepEqual(orderClauses(rExp.sql), orderClauses(rMin.sql));
});

test("union 隐式分支被静态拒绝，显式 select 后通过；union(distinct) 折叠保护标记不产生重复行", async () => {
  for (const mode of ["all", "distinct"] as const) {
    const bare = compileHybridUnit({
      id: "bare_union",
      steps: [
        { id: "a", op: "scan", source: "astra_fwd", time: "all_history" },
        { id: "b", op: "scan", source: "astra_rev", time: "all_history" },
        { id: "u", op: "union", inputs: ["a", "b"], mode },
        { id: "m", op: "aggregate", from: "u", by: ["org"], measures: { n: { op: "count" } } },
      ],
    });
    const res = checkUnit(bare);
    assert.equal(res.ok, false, mode);
    if (!res.ok) {
      assert.equal(res.diagnostics[0]?.code, "GRAPH_INVALID");
      assert.equal(
        res.diagnostics[0]?.message,
        "合并分支包含整表隐式输出列，请先用 select 显式指定要合并的列",
      );
    }
  }

  // Explicit select on both branches passes and deduplicates properly.
  const explicit = compileHybridUnit({
    id: "explicit_union",
    steps: [
      { id: "a0", op: "scan", source: "astra_fwd", time: "all_history" },
      { id: "a", op: "select", from: "a0", cols: ["org", "code", "pay"] },
      { id: "b0", op: "scan", source: "astra_rev", time: "all_history" },
      { id: "b", op: "select", from: "b0", cols: ["org", "code", "pay"] },
      { id: "u", op: "union", inputs: ["a", "b"], mode: "distinct" },
      {
        id: "m",
        op: "aggregate",
        from: "u",
        by: ["org"],
        measures: { total: { op: "sum", column: "pay" } },
      },
    ],
  });
  const okRun = await executeUnit({
    instance,
    unit: explicit,
    catalog,
    manifest,
    clock,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
  });
  if (!okRun.ok) assert.fail(JSON.stringify(okRun.diagnostics));
  assert.deepEqual(
    okRun.result.rows.map((r) => [r.org!.value, r.total!.value]),
    [
      ["OrgA", 60],
      ["OrgB", 40],
    ],
  );

  // union(distinct) combining a k-suppressed branch (D12 avg_score=NULL, sup=TRUE) with an
  // unprotected branch (D12 avg_score=NULL, sup=FALSE) must emit ONE row for D12 with suppressed=true.
  const mixedFlags = compileHybridUnit({
    id: "union_distinct_flags",
    steps: [
      {
        id: "s",
        op: "survey_summarize",
        source: "k_survey",
        time: "latest_on_or_before(clock)",
        by: ["dept"],
        measures: { avg_score: { op: "avg", column: "score" } },
      },
      { id: "b0", op: "scan", source: "open_bench", time: "at(clock)" },
      { id: "b", op: "select", from: "b0", cols: ["dept", "avg_score"] },
      { id: "u", op: "union", inputs: ["s", "b"], mode: "distinct" },
    ],
  });
  const flagRun = await executeUnit({
    instance,
    unit: mixedFlags,
    catalog,
    manifest,
    clock,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
  });
  if (!flagRun.ok) assert.fail(JSON.stringify(flagRun.diagnostics));
  const d12Rows = flagRun.result.rows.filter((r) => r.dept!.value === "D12");
  assert.equal(
    d12Rows.length,
    1,
    "suppressed and unsuppressed NULL rows must collapse into one row",
  );
  assert.deepEqual(d12Rows[0]!.avg_score, { value: null, suppressed: true });
});

test("sort_limit 截断唯一性证明与 left_join 唯一键传播", () => {
  // Entity-layer sort_limit with limit requires order_by to cover a unique key.
  const badEntityLimit = checkUnit(
    unitOver("forward", { op: "sort_limit", order: ["dt desc"], limit: 5 }, ["org", "dt"]),
  );
  assert.equal(badEntityLimit.ok, false);
  if (!badEntityLimit.ok) assert.equal(badEntityLimit.diagnostics[0]?.code, "GRAPH_INVALID");

  const goodEntityLimit = checkUnit(
    unitOver("forward", { op: "sort_limit", order: ["dt desc", "code asc"], limit: 5 }, [
      "org",
      "dt",
    ]),
  );
  assert.equal(goodEntityLimit.ok, true);
  if (goodEntityLimit.ok) {
    const sql = compileGraph(goodEntityLimit.checked, "s").main.sql;
    assert.match(sql, /ORDER BY i\."dt" DESC NULLS LAST, i\."code" ASC NULLS LAST LIMIT 5/);
  }

  // Cohort-layer sort_limit after union(all) (no unique keys) fails closed.
  const badCohortLimit = checkUnit(
    compileHybridUnit({
      id: "cohort_no_uk",
      steps: [
        { id: "a", op: "scan", source: "astra_fwd", time: "all_history" },
        { id: "m1", op: "aggregate", from: "a", by: ["org"], measures: { n: { op: "count" } } },
        { id: "m2", op: "aggregate", from: "a", by: ["org"], measures: { n: { op: "count" } } },
        { id: "u", op: "union", inputs: ["m1", "m2"], mode: "all" },
        { id: "top", op: "sort_limit", from: "u", order: ["n desc"], limit: 1 },
      ],
    }),
  );
  assert.equal(badCohortLimit.ok, false);
  if (!badCohortLimit.ok) assert.equal(badCohortLimit.diagnostics[0]?.code, "GRAPH_INVALID");

  // left_join of cohort([person]) with event source([person, dt, code]) yields unique_keys
  // containing [person, r_dt, r_code], proving downstream dedupe without naming r_person.
  const joinedDedupe = checkUnit(
    compileHybridUnit({
      id: "left_join_uk",
      steps: [
        { id: "h", op: "scan", source: "astra_fwd", time: "all_history" },
        { id: "cohort", op: "dedupe", from: "h", by: ["person"], order: ["dt desc", "code asc"] },
        { id: "l", op: "scan", source: "astra_rev", time: "all_history" },
        {
          id: "j",
          op: "left_join",
          left: "cohort",
          right: "l",
          on: ["person"],
          right_prefix: "r_",
          org_attribution: "left",
        },
        {
          id: "out",
          op: "dedupe",
          from: "j",
          by: ["person"],
          order: ["r_dt asc", "r_code asc"],
        },
        { id: "m", op: "aggregate", from: "out", by: ["org"], measures: { n: { op: "count" } } },
      ],
    }),
  );
  assert.equal(joinedDedupe.ok, true, JSON.stringify(!joinedDedupe.ok && joinedDedupe.diagnostics));
  if (joinedDedupe.ok) {
    const joinNode = joinedDedupe.checked.nodes.find((n) => n.node.id === "j")!;
    assert.deepEqual(joinNode.type.unique_keys, [["person", "r_code", "r_dt"]]);
  }

  // When a non-equated right unique-key column is nullable in R, left_join fails closed.
  const nullableRightJoin = checkUnit(
    compileHybridUnit({
      id: "nullable_right_uk",
      steps: [
        { id: "h", op: "scan", source: "astra_fwd", time: "all_history" },
        { id: "c1", op: "aggregate", from: "h", by: ["org"], measures: { n: { op: "count" } } },
        {
          id: "c2",
          op: "aggregate",
          from: "h",
          by: ["org", "extra"],
          measures: { m: { op: "count" } },
        },
        {
          id: "j",
          op: "left_join",
          left: "c1",
          right: "c2",
          on: ["org"],
          right_prefix: "r_",
        },
        { id: "d", op: "dedupe", from: "j", by: ["org"], order: ["r_extra asc"] },
      ],
    }),
  );
  assert.equal(nullableRightJoin.ok, false);
  if (!nullableRightJoin.ok) assert.equal(nullableRightJoin.diagnostics[0]?.code, "GRAPH_INVALID");
});

test("defineCatalog 严格校验 unique_keys 声明", () => {
  const baseSource = source("ev");
  const bad = (patch: Record<string, unknown>, pattern: RegExp) =>
    assert.throws(
      () => defineCatalog({ sources: { ev: { ...baseSource, ...patch } } }),
      (err: unknown) =>
        err instanceof KernelError &&
        err.diagnostics.some((d) => d.code === "CATALOG_INVALID" && pattern.test(d.message)),
    );

  bad({ unique_keys: [] }, /unique_keys/);
  bad({ unique_keys: [[]] }, /唯一键/);
  bad({ unique_keys: [["code", "code"]] }, /不能重复/);
  bad({ unique_keys: [["missing_col"]] }, /未声明列/);
  bad(
    {
      columns: { ...baseSource.columns, secret: { scalar: "string", title: "姓名", pii: true } },
      unique_keys: [["secret"]],
    },
    /实名列/,
  );
  assert.throws(
    () =>
      defineCatalog({
        sources: {
          surv: {
            id: "surv",
            title: "存续",
            role: "entity_survival",
            table_ref: "surv",
            privacy_tier: "governed_business",
            entity: "employee",
            time_column: "dt",
            time_grain: "month",
            unique_keys: [["person", "dt"]],
            columns: {
              dt: { scalar: "date", title: "日期" },
              person: {
                scalar: "string",
                title: "员工",
                identity: { entity: "employee", class: "entity_key", person_entity: true },
              },
            },
          },
        },
      }),
    /不得声明 unique_keys/,
  );
});

test("群体层 sort_limit 严格满足查看者无干扰（Viewer Non-Interference）", async () => {
  // Case A: org_aggregate with org_columns=[org] and unique_keys=[[code]]; both {pay} and
  // {pay, code} pick structural [org] and return the exact same row (OrgA).
  const tiedUnit = compileHybridUnit({
    id: "cohort_sort_non_interference",
    steps: [
      { id: "base", op: "scan", source: "org_agg_tied", time: "at(clock)" },
      { id: "top", op: "sort_limit", from: "base", order: ["pay desc"], limit: 1 },
      { id: "out", op: "select", from: "top", cols: ["org", "pay"] },
    ],
  });
  const viewerPayOnly: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "pay_only",
    org_clauses: [],
    sources: { org_agg_tied: ["pay"] },
  };
  const viewerPayCode: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "pay_and_code",
    org_clauses: [],
    sources: { org_agg_tied: ["pay", "code"] },
  };
  const runTied = async (viewer: AnalysisViewer) => {
    const res = await executeUnit({
      instance,
      unit: tiedUnit,
      catalog: stampedCatalog,
      manifest,
      clock,
      registry: new UnitRegistry(),
      viewer,
    });
    if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
    return res.result;
  };
  const rPay = await runTied(viewerPayOnly);
  const rCode = await runTied(viewerPayCode);
  assert.deepEqual(
    rPay.rows.map((r) => [r.org!.value, r.pay!.value]),
    [["OrgA", 1]],
  );
  assert.deepEqual(rCode.rows, rPay.rows);
  assert.match(rPay.sql, /ORDER BY i\."pay" DESC NULLS LAST, i\."org" ASC NULLS LAST\) <= 1/);
  assert.match(rCode.sql, /ORDER BY i\."pay" DESC NULLS LAST, i\."org" ASC NULLS LAST\) <= 1/);

  // Case B: two non-structural unique keys [[code_a], [code_b]]; viewer without canonical code_a
  // must fail with ACCESS_UNAUTHORIZED rather than silently switching to code_b.
  const dualUnit = compileHybridUnit({
    id: "cohort_sort_dual_uk",
    steps: [
      { id: "base", op: "scan", source: "org_agg_dual", time: "all_history" },
      { id: "top", op: "sort_limit", from: "base", order: ["pay desc"], limit: 1 },
      { id: "out", op: "select", from: "top", cols: ["org", "dt", "pay"] },
    ],
  });
  const viewerBoth: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "both_codes",
    org_clauses: [],
    sources: { org_agg_dual: ["pay", "code_a", "code_b"] },
  };
  const viewerOnlyB: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "only_b",
    org_clauses: [],
    sources: { org_agg_dual: ["pay", "code_b"] },
  };
  const okBoth = await executeUnit({
    instance,
    unit: dualUnit,
    catalog: stampedCatalog,
    manifest,
    clock,
    registry: new UnitRegistry(),
    viewer: viewerBoth,
  });
  assert.equal(okBoth.ok, true);
  if (okBoth.ok) {
    assert.deepEqual(
      okBoth.result.rows.map((r) => [r.dt!.value, r.pay!.value]),
      [["2026-09-01", 1]],
    );
  }
  const deniedOnlyB = typeCheck({
    unit: dualUnit,
    catalog: stampedCatalog,
    registry: new UnitRegistry(),
    viewer: viewerOnlyB,
    clock,
    manifest,
  });
  assert.equal(deniedOnlyB.ok, false);
  if (!deniedOnlyB.ok) {
    assert.equal(deniedOnlyB.diagnostics[0]?.code, "ACCESS_UNAUTHORIZED");
    assert.match(deniedOnlyB.diagnostics[0]!.message, /code_a/);
  }

  // Case C: join preserves withheld non-structural right unique keys so viewer grants cannot
  // alter which canonical tie-breaker is selected downstream.
  for (const joinOp of ["left_join", "inner_join"] as const) {
    const joinedSort = compileHybridUnit({
      id: `joined_sort_${joinOp}`,
      steps: [
        { id: "l0", op: "scan", source: "org_agg_tied", time: "at(clock)" },
        { id: "l", op: "select", from: "l0", cols: ["org", "pay"] },
        { id: "r", op: "scan", source: "org_agg_dual", time: "all_history" },
        {
          id: "j",
          op: joinOp,
          left: "l",
          right: "r",
          on: ["org"],
          right_prefix: "r_",
          org_attribution: "left",
        },
        { id: "top", op: "sort_limit", from: "j", order: ["pay desc"], limit: 1 },
        { id: "out", op: "select", from: "top", cols: ["org", "pay"] },
      ],
    });
    const viewerMissingCodeA: AnalysisViewer = {
      mode: "analysis",
      viewer_id: "join_only_b",
      org_clauses: [],
      sources: { org_agg_tied: ["pay"], org_agg_dual: ["pay", "code_b"] },
    };
    const denied = typeCheck({
      unit: joinedSort,
      catalog: stampedCatalog,
      registry: new UnitRegistry(),
      viewer: viewerMissingCodeA,
      clock,
      manifest,
    });
    assert.equal(denied.ok, false, joinOp);
    if (!denied.ok) {
      assert.equal(denied.diagnostics[0]?.code, "ACCESS_UNAUTHORIZED", joinOp);
      assert.match(denied.diagnostics[0]!.message, /r_code_a/, joinOp);
    }
  }
});

test("DOUBLE 与 BIGINT 同名折叠关联无 exactPair 时不传播右表唯一键", async () => {
  // Confirm DuckDB itself matches both BIGINT rows against the single DOUBLE row.
  const probeConn = await instance.connect();
  try {
    const r = await probeConn.runAndReadAll(
      "SELECT count(*) AS n FROM left_dbl l LEFT JOIN right_i64 r ON l.code = r.code",
    );
    assert.equal(Number(r.getRowObjectsJson()[0]?.n), 2);
  } finally {
    probeConn.closeSync();
  }
  assert.equal(stampedCatalog.sources.left_dbl!.columns.code!.physical_type, "float64");
  assert.equal(stampedCatalog.sources.right_i64!.columns.code!.physical_type, "int64");

  // left_join collapsing right BIGINT `code` into left DOUBLE `code` must yield no unique_keys.
  const collapsedLeftJoin = compileHybridUnit({
    id: "lossy_left_join_collapsed",
    steps: [
      { id: "l0", op: "scan", source: "left_dbl", time: "at(clock)" },
      { id: "l", op: "select", from: "l0", cols: ["lid", "org", "code"] },
      { id: "r0", op: "scan", source: "right_i64", time: "all_history" },
      { id: "r", op: "select", from: "r0", cols: ["code", "pay"] },
      { id: "j", op: "left_join", left: "l", right: "r", on: ["code"], org_attribution: "left" },
      { id: "d", op: "dedupe", from: "j", by: ["lid"], order: ["code asc"] },
    ],
  });
  const resLeft = typeCheck({
    unit: collapsedLeftJoin,
    catalog: stampedCatalog,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    clock,
    manifest,
  });
  assert.equal(resLeft.ok, false);
  if (!resLeft.ok) assert.equal(resLeft.diagnostics[0]?.code, "GRAPH_INVALID");

  // inner_join with leftUnique=true on exact `lid` and collapsed non-exact `code` must also reject.
  const collapsedInnerJoin = compileHybridUnit({
    id: "lossy_inner_join_collapsed",
    steps: [
      { id: "l0", op: "scan", source: "left_dbl", time: "at(clock)" },
      { id: "l", op: "select", from: "l0", cols: ["lid", "org", "code"] },
      { id: "r0", op: "scan", source: "right_i64", time: "all_history" },
      { id: "r", op: "select", from: "r0", cols: ["lid", "code", "pay"] },
      {
        id: "j",
        op: "inner_join",
        left: "l",
        right: "r",
        on: ["lid", "code"],
        org_attribution: "left",
      },
      { id: "d", op: "dedupe", from: "j", by: ["lid"], order: ["code asc"] },
    ],
  });
  const resInner = typeCheck({
    unit: collapsedInnerJoin,
    catalog: stampedCatalog,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    clock,
    manifest,
  });
  assert.equal(resInner.ok, false);
  if (!resInner.ok) assert.equal(resInner.diagnostics[0]?.code, "GRAPH_INVALID");

  // Keeping the right BIGINT column uncollapsed via right_prefix proves uniqueness cleanly.
  const prefixedLeftJoin = compileHybridUnit({
    id: "lossy_left_join_prefixed",
    steps: [
      { id: "l0", op: "scan", source: "left_dbl", time: "at(clock)" },
      { id: "l", op: "select", from: "l0", cols: ["lid", "org", "code"] },
      { id: "r0", op: "scan", source: "right_i64", time: "all_history" },
      { id: "r", op: "select", from: "r0", cols: ["code", "pay"] },
      {
        id: "j",
        op: "left_join",
        left: "l",
        right: "r",
        on: ["code"],
        right_prefix: "r_",
        org_attribution: "left",
      },
      { id: "d", op: "dedupe", from: "j", by: ["lid"], order: ["r_code asc"] },
      { id: "out", op: "select", from: "d", cols: ["lid", "r_pay"] },
    ],
  });
  const okPrefixed = await executeUnit({
    instance,
    unit: prefixedLeftJoin,
    catalog: stampedCatalog,
    manifest,
    clock,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
  });
  assert.equal(okPrefixed.ok, true, JSON.stringify(!okPrefixed.ok && okPrefixed.diagnostics));
  if (okPrefixed.ok) {
    assert.deepEqual(
      okPrefixed.result.rows.map((r) => [r.lid!.value, r.r_pay!.value]),
      [[1, 10]],
    );
  }
});

test("attach_survival 重置 explicit_columns 为 false，禁止不经 select 直接进入 union", () => {
  for (const mode of ["distinct", "all"] as const) {
    const unit = compileHybridUnit({
      id: `surv_union_${mode}`,
      steps: [
        { id: "a0", op: "scan", source: "astra_fwd", time: "all_history" },
        { id: "a1", op: "select", from: "a0", cols: ["person"] },
        {
          id: "a",
          op: "attach_survival",
          from: "a1",
          source: "surv_tbl",
          time: "at(clock)",
          entity_col: "person",
          right_prefix: "s_",
        },
        { id: "b0", op: "scan", source: "astra_rev", time: "all_history" },
        { id: "b1", op: "select", from: "b0", cols: ["person"] },
        {
          id: "b",
          op: "attach_survival",
          from: "b1",
          source: "surv_tbl",
          time: "at(clock)",
          entity_col: "person",
          right_prefix: "s_",
        },
        { id: "u", op: "union", inputs: ["a", "b"], mode },
        {
          id: "m",
          op: "aggregate",
          from: "u",
          by: ["s_is_active"],
          measures: { n: { op: "count" } },
        },
      ],
    });
    const res = typeCheck({
      unit,
      catalog: stampedCatalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock,
      manifest,
    });
    assert.equal(res.ok, false, mode);
    if (!res.ok) {
      assert.equal(res.diagnostics[0]?.code, "GRAPH_INVALID", mode);
      assert.match(res.diagnostics[0]!.message, /合并分支包含整表隐式输出列/, mode);
    }
  }

  // Adding explicit select after attach_survival satisfies union cleanly.
  const explicitUnit = compileHybridUnit({
    id: "surv_select_union",
    steps: [
      { id: "a0", op: "scan", source: "astra_fwd", time: "all_history" },
      { id: "a1", op: "select", from: "a0", cols: ["person"] },
      {
        id: "a2",
        op: "attach_survival",
        from: "a1",
        source: "surv_tbl",
        time: "at(clock)",
        entity_col: "person",
        right_prefix: "s_",
      },
      { id: "a", op: "select", from: "a2", cols: ["person", "s_is_active"] },
      { id: "b0", op: "scan", source: "astra_rev", time: "all_history" },
      { id: "b1", op: "select", from: "b0", cols: ["person"] },
      {
        id: "b2",
        op: "attach_survival",
        from: "b1",
        source: "surv_tbl",
        time: "at(clock)",
        entity_col: "person",
        right_prefix: "s_",
      },
      { id: "b", op: "select", from: "b2", cols: ["person", "s_is_active"] },
      { id: "u", op: "union", inputs: ["a", "b"], mode: "distinct" },
      {
        id: "m",
        op: "aggregate",
        from: "u",
        by: ["s_is_active"],
        measures: { n: { op: "count" } },
      },
    ],
  });
  const okRes = typeCheck({
    unit: explicitUnit,
    catalog: stampedCatalog,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    clock,
    manifest,
  });
  assert.equal(okRes.ok, true, JSON.stringify(!okRes.ok && okRes.diagnostics));
  if (okRes.ok) {
    const attachNode = okRes.checked.nodes.find((n) => n.node.id === "a2")!;
    assert.equal(attachNode.type.explicit_columns, false);
  }
});

test("逻辑列命名空间统一冲突校验：join 隐去列重名与 derive/window 覆写未授权唯一键均被拒绝", () => {
  // P1-1: Left has unauthorized `r_code_a`; right has `code_a` with `right_prefix: "r_"`.
  // Both viewers ({pay, code_b} and {pay, code_b, code_a}) must receive COLUMN_CONFLICT on both
  // left_join and inner_join so authorization changes can never flip Top 1 tie-breaking.
  const collisionCatalog = defineCatalog({
    sources: {
      left_tbl: {
        id: "left_tbl",
        title: "左汇总表",
        role: "org_aggregate",
        table_ref: "org_agg_tied",
        privacy_tier: "governed_business",
        time_column: "dt",
        time_grain: "month",
        org_scope: { org_column: "org", context_label: "归属组织" },
        columns: {
          dt: { scalar: "date", title: "月份" },
          org: { scalar: "string", title: "组织" },
          pay: { scalar: "number", title: "金额", quantity: "flow" },
          r_code_a: { scalar: "string", title: "左表同名列" },
        },
      },
      right_tbl: {
        id: "right_tbl",
        title: "右汇总表",
        role: "org_aggregate",
        table_ref: "org_agg_dual",
        privacy_tier: "governed_business",
        time_column: "dt",
        time_grain: "month",
        unique_keys: [["code_a"], ["code_b"]],
        org_scope: { org_column: "org", context_label: "归属组织" },
        columns: {
          dt: { scalar: "date", title: "月份" },
          org: { scalar: "string", title: "组织" },
          pay: { scalar: "number", title: "金额", quantity: "flow" },
          code_a: { scalar: "string", title: "编码A" },
          code_b: { scalar: "string", title: "编码B" },
        },
      },
    },
  });
  const collisionManifest = {
    vintage: "v1",
    published_at: "2026-10-01T00:00:00Z",
    watermarks: { left_tbl: "2026-09", right_tbl: "2026-09" },
  };
  for (const joinOp of ["left_join", "inner_join"] as const) {
    const unit = compileHybridUnit({
      id: `join_withheld_collision_${joinOp}`,
      steps: [
        { id: "l", op: "scan", source: "left_tbl", time: "at(clock)" },
        { id: "r", op: "scan", source: "right_tbl", time: "all_history" },
        { id: "j", op: joinOp, left: "l", right: "r", on: ["org"], right_prefix: "r_" },
        { id: "top", op: "sort_limit", from: "j", order: ["pay desc"], limit: 1 },
        { id: "out", op: "select", from: "top", cols: ["org", "r_dt", "pay"] },
      ],
    });
    for (const rightCols of [
      ["pay", "code_b"],
      ["pay", "code_b", "code_a"],
    ]) {
      const viewer: AnalysisViewer = {
        mode: "analysis",
        viewer_id: `v_${joinOp}_${rightCols.join("_")}`,
        org_clauses: [],
        sources: { left_tbl: ["pay"], right_tbl: rightCols },
      };
      const res = typeCheck({
        unit,
        catalog: collisionCatalog,
        registry: new UnitRegistry(),
        viewer,
        clock,
        manifest: collisionManifest,
      });
      assert.equal(res.ok, false, `${joinOp} (${rightCols.join(",")})`);
      if (!res.ok) {
        assert.ok(
          res.diagnostics.some((d) => d.code === "COLUMN_CONFLICT"),
          JSON.stringify(res.diagnostics),
        );
      }
    }
  }

  // P1-2: derive and window must NOT shadow an unauthorized column (`code_a`) and hijack its
  // unique_keys proof under sort_limit.
  const viewerWithoutCodeA: AnalysisViewer = {
    mode: "analysis",
    viewer_id: "no_code_a",
    org_clauses: [],
    sources: { org_agg_dual: ["pay", "code_b"] },
  };
  const deriveShadow = compileHybridUnit({
    id: "derive_shadow_withheld_uk",
    steps: [
      { id: "s", op: "scan", source: "org_agg_dual", time: "all_history" },
      { id: "d", op: "derive", from: "s", cols: { code_a: { expr: "pay" } } },
      { id: "top", op: "sort_limit", from: "d", order: ["pay desc"], limit: 1 },
      { id: "out", op: "select", from: "top", cols: ["org", "dt", "pay"] },
    ],
  });
  const windowShadow = compileHybridUnit({
    id: "window_shadow_withheld_uk",
    steps: [
      { id: "s", op: "scan", source: "org_agg_dual", time: "all_history" },
      {
        id: "w",
        op: "window",
        from: "s",
        partition_by: ["org"],
        functions: { code_a: { fn: "count" } },
      },
      { id: "top", op: "sort_limit", from: "w", order: ["pay desc"], limit: 1 },
      { id: "out", op: "select", from: "top", cols: ["org", "dt", "pay"] },
    ],
  });
  for (const unit of [deriveShadow, windowShadow]) {
    const res = typeCheck({
      unit,
      catalog: stampedCatalog,
      registry: new UnitRegistry(),
      viewer: viewerWithoutCodeA,
      clock,
      manifest,
    });
    assert.equal(res.ok, false, unit.id);
    if (!res.ok) {
      assert.ok(
        res.diagnostics.some((d) => d.code === "COLUMN_CONFLICT"),
        `${unit.id}: ${JSON.stringify(res.diagnostics)}`,
      );
    }
  }

  // P1-1 (round 3): org_aggregate retains `withheld_pii` on CohortRelation so `derive` cannot
  // shadow a PII org key and hijack its implicit unique_keys proof.
  const piiOrgAggCatalog = defineCatalog({
    sources: {
      org_pii: {
        id: "org_pii",
        title: "含敏感部门键汇总表",
        role: "org_aggregate",
        table_ref: "org_pii",
        privacy_tier: "governed_business",
        time_column: "dt",
        time_grain: "month",
        org_scope: { org_column: "org", dept_id_column: "dept", context_label: "归属组织" },
        columns: {
          dt: { scalar: "date", title: "月份" },
          org: { scalar: "string", title: "组织" },
          dept: { scalar: "string", title: "部门", pii: true },
          code: { scalar: "string", title: "编码" },
          pay: { scalar: "number", title: "金额", quantity: "flow" },
        },
      },
    },
  });
  const piiShadowUnit = compileHybridUnit({
    id: "org_agg_derive_shadow_pii_key",
    steps: [
      { id: "s", op: "scan", source: "org_pii", time: "at(clock)" },
      { id: "d", op: "derive", from: "s", cols: { dept: { expr: "pay" } } },
      { id: "top", op: "sort_limit", from: "d", order: ["pay desc"], limit: 1 },
      { id: "out", op: "select", from: "top", cols: ["code", "pay"] },
    ],
  });
  const piiRes = typeCheck({
    unit: piiShadowUnit,
    catalog: piiOrgAggCatalog,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    clock,
    manifest: {
      vintage: "v1",
      published_at: "2026-10-01T00:00:00Z",
      watermarks: { org_pii: "2026-09" },
    },
  });
  assert.equal(piiRes.ok, false);
  if (!piiRes.ok) {
    assert.ok(
      piiRes.diagnostics.some((d) => d.code === "COLUMN_CONFLICT"),
      JSON.stringify(piiRes.diagnostics),
    );
  }

  // P2-2 (round 3): strict-anonymous `answer_derive` checks full logical namespace so renaming
  // onto an unauthorized column is rejected identically regardless of viewer column grants.
  const surveyCatalog = defineCatalog({
    sources: {
      nps: {
        id: "nps",
        title: "敬业度调研",
        role: "anonymous_survey",
        table_ref: "nps",
        privacy_tier: "strict_anonymous",
        time_column: "wave",
        time_grain: "wave",
        k_anonymity: 5,
        org_scope: { org_column: "org", context_label: "调研组织" },
        safe_slice_dimensions: ["org"],
        columns: {
          wave: { scalar: "date", title: "期次" },
          resp_id: {
            scalar: "string",
            title: "答卷",
            identity: { entity: "resp", class: "anonymous_key" },
          },
          org: { scalar: "string", title: "组织" },
          score: { scalar: "number", title: "评分", quantity: "ordinal" },
          promoter: { scalar: "number", title: "推荐者", quantity: "attribute" },
        },
      },
    },
  });
  const surveyUnit = compileHybridUnit({
    id: "survey_answer_derive_shadow",
    steps: [
      {
        id: "agg",
        op: "survey_summarize",
        source: "nps",
        time: "at(clock)",
        by: ["org"],
        answer_derive: {
          promoter: { expr: "case when score >= 9 then 1 else 0 end" },
        },
        measures: { rate: { op: "avg", column: "promoter" } },
      },
    ],
  });
  const surveyManifest = {
    vintage: "v1",
    published_at: "2026-10-01T00:00:00Z",
    watermarks: { nps: "2026-09" },
  };
  for (const granted of [["score"], ["score", "promoter"]]) {
    const res = typeCheck({
      unit: surveyUnit,
      catalog: surveyCatalog,
      registry: new UnitRegistry(),
      viewer: {
        mode: "analysis",
        viewer_id: `survey_${granted.join("_")}`,
        org_clauses: [],
        sources: { nps: granted },
      },
      clock,
      manifest: surveyManifest,
    });
    assert.equal(res.ok, false, granted.join(","));
    if (!res.ok) {
      assert.ok(
        res.diagnostics.some((d) => d.code === "COLUMN_CONFLICT"),
        JSON.stringify(res.diagnostics),
      );
    }
  }

  // P1-2 (round 4): `attach_survival` propagates right-side `withheld_pii` so `derive` cannot
  // shadow a PII survival column (`s_dt`) and hijack its `unique_keys` proof.
  const piiSurvCatalog = defineCatalog({
    sources: {
      anchor: {
        id: "anchor",
        title: "入职队列",
        role: "entity_state",
        table_ref: "astra_fwd",
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "dt",
        time_grain: "month",
        org_scope: { org_column: "org", context_label: "入职组织" },
        columns: {
          dt: { scalar: "date", title: "月份" },
          person: {
            scalar: "string",
            title: "人员",
            identity: { entity: "employee", class: "entity_key", person_entity: true },
          },
          org: { scalar: "string", title: "组织" },
        },
      },
      surv_pii: {
        id: "surv_pii",
        title: "含实名时间列存续流",
        role: "entity_survival",
        table_ref: "surv_tbl",
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "dt",
        time_grain: "month",
        columns: {
          dt: { scalar: "date", title: "状态月份", pii: true },
          person: {
            scalar: "string",
            title: "人员",
            identity: { entity: "employee", class: "entity_key", person_entity: true },
          },
          is_active: { scalar: "boolean", title: "在职" },
        },
      },
    },
  });
  const survPiiShadowUnit = compileHybridUnit({
    id: "attach_survival_shadow_pii_dt",
    steps: [
      { id: "a", op: "scan", source: "anchor", time: "at(clock)" },
      {
        id: "j",
        op: "attach_survival",
        from: "a",
        source: "surv_pii",
        time: "all_history",
        entity_col: "person",
        right_prefix: "s_",
      },
      { id: "d", op: "derive", from: "j", cols: { s_dt: { expr: "1" } } },
      { id: "dd", op: "dedupe", from: "d", by: ["person"], order: ["s_dt asc"] },
      {
        id: "m",
        op: "aggregate",
        from: "dd",
        by: ["s_is_active"],
        measures: { n: { op: "count" } },
      },
    ],
  });
  const survPiiRes = typeCheck({
    unit: survPiiShadowUnit,
    catalog: piiSurvCatalog,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
    clock,
    manifest: {
      vintage: "v1",
      published_at: "2026-10-01T00:00:00Z",
      watermarks: { anchor: "2026-09", surv_pii: "2026-09" },
    },
  });
  assert.equal(survPiiRes.ok, false);
  if (!survPiiRes.ok) {
    assert.ok(
      survPiiRes.diagnostics.some((d) => d.code === "COLUMN_CONFLICT"),
      JSON.stringify(survPiiRes.diagnostics),
    );
  }
});
