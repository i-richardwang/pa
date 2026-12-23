import assert from "node:assert/strict";
import { after, test } from "node:test";
import { DuckDBInstance } from "@duckdb/node-api";
import { defineCatalog } from "../src/engine/catalog.ts";
import { compileGraph } from "../src/engine/compiler.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import type { ViewerContext } from "../src/engine/types.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import { type FixtureData, catalogFor, manifestOf, VIEWERS } from "./fixture.ts";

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
        printf('c%03d', (n * 77) % ${ROWS}) AS code, CAST(n AS DOUBLE) AS pay
      FROM range(${ROWS}) t(n) ORDER BY n ${direction}`);
} finally {
  conn.closeSync();
}
const source = (id: string) => ({
  id,
  title: id,
  role: "entity_event" as const,
  table_ref: id,
  privacy_tier: "governed_business" as const,
  entity: "participant",
  time_column: "dt",
  time_grain: "day" as const,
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
    pay: { scalar: "number" as const, title: "金额", sensitivity: ["pay"] },
  },
});
const catalog = defineCatalog({
  sources: { forward: source("forward"), backward: source("backward") },
});
const manifest = {
  vintage: "v1",
  published_at: "2026-09-30",
  watermarks: { forward: "2026-09-30", backward: "2026-09-30" },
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

async function rows(table: string, step: object, cols: string[]) {
  const res = await executeUnit({
    instance,
    unit: unitOver(table, step, cols),
    catalog,
    manifest,
    clock,
    registry: new UnitRegistry(),
    viewer: VIEWERS.all,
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

test("去重保留哪一行与数据的物理顺序无关，并列时取其余列最小的一行", async () => {
  const dedupe = (keep: string) => ({ op: "dedupe", by: ["org"], order: ["dt desc"], keep });
  for (const [keep, day] of [
    ["first", "2026-09-02"],
    ["last", "2026-09-01"],
  ] as const) {
    const kept = await settled(dedupe(keep), ["org", "dt", "code"]);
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
      assert.equal(code, tied.toSorted()[0]);
    }
  }
});

test("逐行取值的窗口函数在并列时与数据的物理顺序无关", async () => {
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
  for (const order of [["dt"], ["dt desc"]]) {
    const step = { op: "window", by: ["org"], order, functions };
    const read = await settled(step, ["org", "code", ...Object.keys(functions)]);
    assert.equal(read.length, ROWS);
    // Every function reads one and the same sequence.
    for (const [, code, nth, , , , , latest, soFar] of read)
      assert.deepEqual([latest, soFar], [code, nth]);
  }
});

test("并列的行名次相同，未指定范围的累计把并列的行一并计入", async () => {
  const functions = {
    place: { fn: "rank" },
    dense: { fn: "dense_rank" },
    framed: { fn: "rank", frame: "running" },
    through: { fn: "count" },
  };
  const step = { op: "window", by: ["org"], order: ["dt"], functions };
  const read = await settled(step, ["dt", ...Object.keys(functions)]);
  const tied = ROWS / 6;
  assert.deepEqual(
    [...new Set(read.map((r) => JSON.stringify(r)))].map((r) => JSON.parse(r)),
    [
      ["2026-09-01", 1, 1, 1, tied],
      ["2026-09-02", tied + 1, 2, tied + 1, tied * 2],
    ],
  );
});

test("由顺序决定结果的步骤必须写明排序", () => {
  const codes = (step: object) => {
    const res = typeCheck({
      unit: unitOver("forward", step, ["org"]),
      catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock,
      manifest,
    });
    return res.ok ? [] : res.diagnostics.map((d) => `${d.code} ${d.message}`);
  };
  assert.deepEqual(codes({ op: "dedupe", by: ["org"], order: [] }), [
    "GRAPH_INVALID 去重（dedupe）需要 order_by",
  ]);
  for (const fn of ["first_value", "last_value"]) {
    const step = { op: "window", by: ["org"], functions: { v: { fn, column: "code" } } };
    assert.deepEqual(codes(step), [`GRAPH_INVALID 窗口函数「${fn}」需要 order_by`]);
    assert.deepEqual(codes({ ...step, order: ["dt"] }), []);
  }
  // An aggregate over the whole partition needs no order.
  assert.deepEqual(
    codes({ op: "window", by: ["org"], functions: { v: { fn: "max", column: "code" } } }),
    [],
  );
});

test("并列时只用本就可读的列区分：不读假名、敏感域与越权组织列，唯一键已定序时不再补列", () => {
  const source_ids = [
    "staff_snapshot",
    "terminations",
    "promotions",
    "employment_survival",
    "headcount_plan",
    "enps_survey",
    "offers",
  ] as const;
  const staff = catalogFor(
    Object.fromEntries(source_ids.map((id) => [id, id])) as Record<keyof FixtureData, string>,
  );
  /** Columns the dedupe of `source` orders by. */
  const orderOf = (id: string, order: string[], viewer: ViewerContext) => {
    const unit = compileHybridUnit({
      id: "tied",
      steps: [
        { id: "base", op: "scan", source: id, time: "all_history" },
        { id: "x", op: "dedupe", from: "base", by: ["employee_id"], order },
        {
          id: "out",
          op: "aggregate",
          from: "x",
          by: [],
          measures: { n: { op: "count" } },
        },
      ],
    });
    const res = typeCheck({
      unit,
      catalog: staff,
      registry: new UnitRegistry(),
      viewer,
      clock: { kind: "point", at: "2026-10" },
      manifest: manifestOf("v1", { staff_snapshot: "2026-12", promotions: "2026-12-31" }),
    });
    if (!res.ok) assert.fail(JSON.stringify(res.diagnostics));
    const [, over] = /row_number\(\) OVER \((.*)\) = 1/.exec(
      compileGraph(res.checked, "s").main.sql,
    )!;
    return [...over!.split("ORDER BY")[1]!.matchAll(/i\."(\w+)"/g)].map((m) => m[1]);
  };
  assert.deepEqual(orderOf("promotions", ["promotion_date desc"], VIEWERS.all), [
    "promotion_date",
    "department_id",
    "dept_path",
    "from_level",
    "org_name",
    "to_level",
  ]);
  assert.ok(
    !orderOf("promotions", ["promotion_date desc"], VIEWERS.deptA).includes("org_name"),
    "a column above the granted organizations",
  );
  const snapshot = orderOf("staff_snapshot", ["job_level desc"], VIEWERS.all);
  for (const column of ["employee_id", "manager_id", "perf_rating"])
    assert.ok(!snapshot.includes(column), column);
  assert.deepEqual(orderOf("staff_snapshot", ["snapshot_month desc"], VIEWERS.all), [
    "snapshot_month",
  ]);
});
