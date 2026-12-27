import { compareSql } from "./reference_check.ts";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { compileDrilldown, compileGraph } from "../src/engine/compiler.ts";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import { defineCatalog, type SourceSpec } from "../src/engine/catalog.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { checkDrillPlan, typeCheck } from "../src/engine/type_checker.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import type { AnalysisUnit, GraphNode, JoinNode } from "../src/engine/ir.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import type { TimeBinding } from "../src/engine/temporal.ts";
import {
  buildFixture,
  clock,
  col,
  eq,
  lit,
  plain,
  retention18mUnit,
  unit,
  VIEWERS,
} from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());
const conn = await fx.instance.connect();
try {
  for (const [name, keys] of [
    ["data_a", ["A", "A", "B", null, null]],
    ["data_b", ["B", "B", "B", "C", null, null, null]],
  ] as const) {
    await conn.run(
      `create table ${name} (person varchar, org varchar, period date, amount double)`,
    );
    for (const month of ["2026-10-01", "2026-11-01"])
      for (const [i, key] of keys.entries())
        await conn.run(`insert into ${name} values ($1,$2,$3,1)`, [String(i), key, month]);
  }
} finally {
  conn.closeSync();
}
function source(id: string, k: number): SourceSpec {
  return {
    id,
    title: id,
    table_ref: id,
    entity: "person",
    role: "entity_state",
    privacy_tier: "governed_business",
    k_anonymity: k,
    time_column: "period",
    time_grain: "month",
    org_scope: { org_column: "org", context_label: "所属组织" },
    columns: {
      org: {
        title: "组织",
        scalar: "string",
        ordered_values: ["A", "B", "C"],
      },
      person: {
        title: "主体",
        scalar: "string",
        identity: { class: "entity_key", entity: "person" },
      },
      period: { title: "时期", scalar: "date" },
      amount: { title: "数量", scalar: "number", quantity: "stock" },
    },
  };
}
const catalog = defineCatalog({
  sources: { data_a: source("data_a", 2), data_b: source("data_b", 3) },
});
const ctx = {
  catalog,
  registry: new UnitRegistry(),
  viewer: VIEWERS.all,
  instance: fx.instance,
  manifest: { ...fx.manifest, watermarks: { data_a: "2026-11", data_b: "2026-11" } },
  clock: { kind: "series", points: ["2026-10", "2026-11"] } as ClockSpec,
};
const at: TimeBinding = { mode: "at", point: clock };
const fixed: TimeBinding = { mode: "at", point: { kind: "literal_month", value: "2026-11" } };
const join: JoinNode = {
  id: "both",
  op: "join",
  join_type: "full",
  left: "a",
  right: "b",
  on: [{ left: "org", right: "org" }],
};
function graph(left = at, right = at, patch: Partial<JoinNode> = {}) {
  const nodes: GraphNode[] = [];
  for (const [id, time] of [
    ["a", left],
    ["b", right],
  ] as const) {
    const input = `raw_${id}`;
    nodes.push(
      { id: input, op: "scan", source: `data_${id}`, time },
      { id, op: "aggregate", input, group_by: ["org"], measures: { [id]: { op: "count" } } },
    );
  }
  return unit("aligned", [...nodes, { ...join, ...patch }], "both");
}
function check(u: AnalysisUnit) {
  const result = typeCheck({ ...ctx, unit: u });
  if (!result.ok) assert.fail(JSON.stringify(result.diagnostics));
  return result.checked;
}
function rejected(u: AnalysisUnit, code: string) {
  const result = typeCheck({ ...ctx, unit: u });
  assert.ok(!result.ok && result.diagnostics.some((d) => d.code === code));
}

test("full join matches NULL groups, preserves both sides independently and broadcasts either clock", async () => {
  for (const [left, right] of [
    [at, at],
    [at, fixed],
    [fixed, at],
    [fixed, fixed],
  ] as const) {
    const u = graph(left, right);
    await compareSql({ ...ctx, unit: u, clock: { kind: "point", at: "2026-11" } });
    assert.deepEqual(compileHybridUnit(formatHybridUnit(u)), u);
    const r = await executeUnit({ ...ctx, unit: u });
    if (!r.ok) assert.fail(JSON.stringify(r.diagnostics));
    const { sql, checked, rows, meta, run_facts } = r.result;
    assert.match(sql, /FULL OUTER JOIN/);
    assert.match(sql, /l\."org" IS NOT DISTINCT FROM r\."org"/);
    assert.match(sql, /coalesce\(l\."org", r\."org"\) AS "org"/);
    const out = checked.output.type;
    assert.ok(out.layer === "cohort");
    assert.equal(out.k_anonymity, 3);
    assert.deepEqual(out.unique_keys, [["org"]]);
    assert.deepEqual(out.columns.org!.ordered_values, ["A", "B", "C"]);
    assert.ok(
      out.columns.org!.public_group_key && out.columns.a!.nullable && out.columns.b!.nullable,
    );
    assert.deepEqual(out.row_suppression_flags, []);
    assert.equal(out.suppression_flags.length, 2);
    assert.equal(out.columns.org!.drill_source, undefined);
    for (const name of ["a", "b"])
      assert.deepEqual(out.columns[name]?.drill_source?.group_bindings, [
        { group_key: "org", output_key: "org" },
      ]);
    const clocks: (string | undefined)[] =
      left === fixed && right === fixed ? [undefined] : ["2026-10", "2026-11"];
    assert.equal(rows.length, clocks.length * 4);
    assert.equal(meta.suppressed_cell_count, clocks.length * 2);
    assert.deepEqual(
      run_facts.gates.filter((gate) => gate.kind === "suppressed"),
      [{ kind: "suppressed", thresholds: [2, 3], cells: clocks.length * 2 }],
    );
    for (const label of clocks) {
      const rs = rows.filter((row) => row.__clock_label?.value === label);
      assert.equal(rs.length, 4);
      const find = (v: string | null) => rs.find((row) => row.org!.value === v)!;
      assert.deepEqual(find("A").a, { value: 2 });
      assert.deepEqual(find("A").b, { value: null });
      assert.deepEqual(find("B").a, { value: null, suppressed: true });
      assert.deepEqual(find("B").b, { value: 3 });
      assert.deepEqual(find("C").a, { value: null });
      assert.deepEqual(find("C").b, { value: null, suppressed: true });
      assert.deepEqual(find(null).a, { value: 2 });
      assert.deepEqual(find(null).b, { value: 3 });
    }
  }
});

test("cohort-only and guarded join boundaries, attribution, key validation and stock proof", () => {
  rejected(graph(at, at, { left: "raw_a", right: "raw_b" }), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN");
  rejected(graph(at, at, { right: "raw_b" }), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN");
  rejected(graph(at, at, { on: [{ left: "constructor", right: "org" }] }), "REFERENCE_UNKNOWN");
  rejected(
    graph(at, at, {
      horizon_guard: { policy: "exclude_immature", anchor_col: "org", amount: 1, unit: "month" },
    }),
    "GRAPH_INVALID",
  );
  const org = graph();
  const scan = org.nodes[0]!;
  if (scan.op === "scan") scan.alias_org_context = "原组织";
  rejected(org, "ORG_ATTRIBUTION_AMBIGUOUS");
  const cross = graph(at, at, { on: [], right_prefix: "r_" });
  for (const n of cross.nodes)
    if (n.op === "aggregate") n.measures[`stock_${n.id}`] = { op: "sum", column: "amount" };
  const out = check(cross).output.type;
  assert.deepEqual(out.unique_keys, []);
  assert.equal(out.columns.stock_a!.stock?.kind, "unsummable");
  assert.equal(out.columns.r_stock_b!.stock?.kind, "unsummable");
});

test("self-alignment renames flag collisions and never fills an unsupported value", async () => {
  const u = graph(at, at, { right: "a", right_prefix: "other_" });
  u.nodes.push({
    id: "fill",
    op: "derive",
    input: u.output,
    columns: { filled: { expr: { kind: "coalesce", args: [col("other_a"), lit(99)] } } },
  });
  u.output = "fill";
  await compareSql({ ...ctx, unit: u, clock: { kind: "point", at: "2026-11" } });
  const r = await executeUnit({ ...ctx, unit: u });
  assert.ok(r.ok);
  const out = r.result.checked.output.type;
  assert.ok(out.layer === "cohort");
  assert.equal(new Set(out.suppression_flags).size, 2);
  assert.notDeepEqual(out.columns.a!.suppression_flags, out.columns.other_a!.suppression_flags);
  for (const row of r.result.rows.filter((row) => row.org!.value === "B"))
    assert.deepEqual(row.filled, { value: null, suppressed: true });
  assert.equal(r.result.meta.suppressed_cell_count, 6);
});

test("CSE distinguishes equal SQL with different bound literals and reuses a salt independently", async () => {
  const values = ["A", "B", "A", "\0P0\0", "$1"];
  const nodes: GraphNode[] = [];
  const inputs = values.map((value, i) => {
    const input = `read_${i}`;
    const filter = `filter_${i}`;
    const id = `n_${i}`;
    nodes.push(
      { id: input, op: "scan", source: "staff_snapshot", time: at },
      {
        id: filter,
        op: "filter",
        input,
        predicate: eq(col("org_name"), lit(value.length === 1 ? `Org ${value}` : value)),
      },
      {
        id,
        op: "aggregate",
        input: filter,
        group_by: ["org_name"],
        measures: { size: { op: "count" } },
      },
    );
    return id;
  });
  const u = unit(
    "combined",
    [...nodes, { id: "result", op: "union", inputs, mode: "all" }],
    "result",
  );
  const r = await executeUnit({ ...ctx, ...fx, unit: u });
  if (!r.ok) assert.fail(JSON.stringify(r.diagnostics));
  assert.equal(r.result.checked.output.type.columns.size?.drill_source, undefined);
  const plan = compileGraph(r.result.checked, "Org A");
  assert.equal(plan.main.params.filter((p) => p === "Org A").length, 2);
  assert.ok(plan.main.params.includes("$1") && plan.main.params.includes("\0P0\0"));
  assert.equal(plan.main.sql.match(/read_parquet\(/g)?.length, 1);
  assert.equal(plan.main.sql.match(/count\(\*\)/g)?.length, 4);
  assert.ok(!plan.main.sql.includes("\0"));
  const names = plain(r.result.rows).map((row) => row.org_name);
  assert.deepEqual(names, ["Org A", "Org A", "Org B", "Org A", "Org A", "Org B"]);
});

test("identical horizon branches retain distinct probes even with a shared upstream", async () => {
  const base = retention18mUnit();
  const registry = new UnitRegistry();
  registry.register(base);
  const u = unit(
    "twice",
    [
      { id: "l", op: "call", unit_id: base.id, args: {} },
      { id: "r", op: "call", unit_id: base.id, args: {} },
      {
        id: "aligned",
        op: "join",
        left: "l",
        right: "r",
        join_type: "full",
        on: [],
        right_prefix: "r_",
      },
    ],
    "aligned",
  );
  const result = await executeUnit({
    ...ctx,
    ...fx,
    registry,
    unit: u,
    clock: { kind: "point", at: "2026-11" },
  });
  if (!result.ok) assert.fail(JSON.stringify(result.diagnostics));
  const probes = result.result.meta.censored_counts;
  assert.deepEqual(
    probes.map((p) => p.node_id),
    ["l__joined", "r__joined"],
  );
  assert.equal(probes[0]!.count, probes[1]!.count);
  assert.equal(result.result.sql.match(/"__guard_[lr]__joined" AS \(/g)?.length, 2);
});

test("an unmatched row cannot fabricate a value through coalesce", async () => {
  const u = graph();
  u.nodes.push({
    id: "fill",
    op: "derive",
    input: "both",
    columns: { filled: { expr: { kind: "coalesce", args: [col("a"), lit(99)] } } },
  });
  u.output = "fill";
  await compareSql({ ...ctx, unit: u, clock: { kind: "point", at: "2026-11" } });
  const plainResult = await executeUnit({ ...ctx, unit: u });
  assert.ok(plainResult.ok);
  assert.deepEqual(plainResult.result.rows.find((r) => r.org!.value === "C")!.filled, {
    value: null,
  });
});

test("a non-exact numeric key loses uniqueness and a private key retains its whole-row gate", async () => {
  const u = graph(at, at, { on: [{ left: "amount", right: "amount" }] });
  for (const node of u.nodes) if (node.op === "aggregate") node.group_by = ["amount"];
  await compareSql({ ...ctx, unit: u, clock: { kind: "point", at: "2026-11" } });
  const r = await executeUnit({ ...ctx, unit: u });
  if (!r.ok) assert.fail(JSON.stringify(r.diagnostics));
  const out = r.result.checked.output.type;
  assert.deepEqual(out.unique_keys, []);
  assert.ok(!out.columns.amount!.public_group_key);
  assert.ok(r.result.run_facts.gates.some((gate) => gate.kind === "min_support"));
});

test("compatible survey_summarize metrics fuse into one scan and preserve per-member k-suppression", async () => {
  const s1: GraphNode = {
    id: "s1",
    op: "survey_summarize",
    source: "enps_survey",
    time: { mode: "latest_on_or_before", point: clock },
    group_by: ["department_id"],
    measures: { total_n: { op: "count", title: "总答卷" } },
  };
  const s2: GraphNode = {
    id: "s2",
    op: "survey_summarize",
    source: "enps_survey",
    time: { mode: "latest_on_or_before", point: clock },
    group_by: ["department_id"],
    answer_derive: {
      top: {
        expr: {
          kind: "case_when",
          branches: [
            {
              when: { kind: "binary", op: "gte", left: col("score"), right: lit(9) },
              result: lit(1),
            },
          ],
          else: lit(0),
        },
        title: "高分",
      },
    },
    measures: {
      top_n: { op: "count", where: eq(col("top"), lit(1)), title: "高分答卷" },
      perfect_n: { op: "count", where: eq(col("score"), lit(10)), title: "满分答卷" },
    },
  };
  const runFx = (u: AnalysisUnit) =>
    executeUnit({
      ...fx,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      unit: u,
    });
  const combined = await runFx(
    unit(
      "fused_survey",
      [
        s1,
        s2,
        {
          id: "joined",
          op: "join",
          left: "s1",
          right: "s2",
          join_type: "full",
          on: [{ left: "department_id", right: "department_id" }],
          org_attribution: { mode: "left" },
        },
      ],
      "joined",
    ),
  );
  if (!combined.ok) assert.fail(JSON.stringify(combined.diagnostics));
  const solo1 = await runFx(unit("solo1", [s1], "s1"));
  const solo2 = await runFx(unit("solo2", [s2], "s2"));
  if (!solo1.ok || !solo2.ok) assert.fail("solo survey execution failed");
  assert.equal(combined.result.sql.match(/read_parquet\(/g)?.length, 2);
  assert.match(combined.result.sql, /"__latest_0" AS \(/);
  assert.match(combined.result.sql, /"__survey_0" AS \(/);
  const rows1 = solo1.result.rows;
  const rows2 = solo2.result.rows;
  for (const row of combined.result.rows) {
    const dept = row.department_id!.value;
    const r1 = rows1.find((x) => x.department_id!.value === dept)!;
    const r2 = rows2.find((x) => x.department_id!.value === dept)!;
    assert.deepEqual(row.total_n, r1.total_n);
    assert.deepEqual(row.top_n, r2.top_n);
    assert.deepEqual(row.perfect_n, r2.perfect_n);
  }
});

test("a right-side NULL group drills only its own scan and clock", async () => {
  const u = graph(at, at, { right_prefix: "r_" });
  const lineage = check(u).output.type.columns.r_b!.drill_source!;
  assert.deepEqual(lineage.group_bindings, [{ group_key: "org", output_key: "org" }]);
  const result = checkDrillPlan(
    {
      ...ctx,
      unit: u,
      viewer: {
        mode: "drilldown",
        viewer_id: "reader",
        org_clauses: [],
        sources: { data_b: { columns: ["period", "org", "amount", "person"], pii_columns: [] } },
      },
    },
    lineage.agg_node_id,
    lineage.measure_key,
  );
  assert.ok(result.ok, JSON.stringify(result));
  assert.deepEqual(Object.keys(result.checked.accessed_sources), ["data_b"]);
  const stmt = compileDrilldown(
    result.checked,
    { coordinates: { org: null }, clock_label: "2026-11" },
    "test",
  );
  const db = await fx.instance.connect();
  try {
    const records = await db.runAndReadAll(
      `${stmt.sql}SELECT org, suppressed FROM cell_rows CROSS JOIN cell_gate`,
      stmt.params,
    );
    assert.deepEqual(records.getRowObjectsJson(), Array(3).fill({ org: null, suppressed: false }));
  } finally {
    db.closeSync();
  }
});

test("coalesced keys require exact physical equivalence and cross-grain coordinates stay independent", () => {
  const u = graph(at, at, { on: [{ left: "amount", right: "amount" }] });
  for (const node of u.nodes) if (node.op === "aggregate") node.group_by = ["amount"];
  const cols = check(u).output.type.columns;
  assert.equal(cols.a?.drill_source, undefined);
  assert.equal(cols.b?.drill_source, undefined);
  const v = graph(at, at, { on: [], right_prefix: "r_" });
  for (const node of v.nodes) if (node.op === "aggregate" && node.id === "b") node.group_by = [];
  const output = check(v).output.type.columns;
  assert.deepEqual(output.a?.drill_source?.group_bindings, [
    { group_key: "org", output_key: "org" },
  ]);
  assert.deepEqual(output.r_b?.drill_source?.group_bindings, []);
});

test("nullable value inputs and paired correlation use only participating records", async () => {
  const db = await fx.instance.connect();
  try {
    await db.run(
      "CREATE TABLE pairs AS SELECT *, CASE WHEN person='0' THEN NULL ELSE amount END AS x, CASE WHEN person='1' THEN NULL ELSE amount END AS y FROM data_a",
    );
    const src = source("pairs", 0);
    const catalog = defineCatalog({
      sources: {
        pairs: {
          ...src,
          columns: {
            ...src.columns,
            x: { title: "甲", scalar: "number" },
            y: { title: "乙", scalar: "number" },
          },
        },
      },
    });
    const u = unit(
      "paired",
      [
        { id: "s", op: "scan", source: "pairs", time: at },
        {
          id: "a",
          op: "aggregate",
          input: "s",
          group_by: [],
          measures: {
            all_rows: { op: "count" },
            count_x: { op: "count", column: "x" },
            mean: { op: "avg", column: "y" },
            paired: { op: "corr", column: "x", column_b: "y" },
            filtered: { op: "corr", column: "x", column_b: "y", where: eq(col("org"), lit("B")) },
          },
        },
      ],
      "a",
    );
    for (const [key, count] of [
      ["all_rows", 5],
      ["count_x", 4],
      ["mean", 4],
      ["paired", 3],
      ["filtered", 1],
    ] as const) {
      const result = checkDrillPlan(
        {
          ...ctx,
          catalog,
          unit: u,
          manifest: { ...ctx.manifest, watermarks: { pairs: "2026-11" } },
          viewer: { ...VIEWERS.all, mode: "drilldown" },
        },
        "a",
        key,
      );
      assert.ok(result.ok, JSON.stringify(result));
      const stmt = compileDrilldown(
        result.checked,
        { coordinates: {}, clock_label: "2026-11" },
        "test",
      );
      const rows = await db.runAndReadAll(`${stmt.sql} SELECT person FROM cell_rows`, stmt.params);
      assert.equal(rows.getRowObjectsJson().length, count, key);
    }
  } finally {
    db.closeSync();
  }
});

test("reference SQL propagates protected cohorts through unions, windows, rollups and existence joins", async () => {
  const run = (u: AnalysisUnit) =>
    compareSql({ ...ctx, unit: u, clock: { kind: "point", at: "2026-11" } });
  for (const join_type of ["anti", "semi", "inner", "left"] as const) {
    const { sql } = await run(graph(at, at, { join_type }));
    if (join_type === "anti" || join_type === "semi") assert.match(sql, /EXISTS .*NOT \(COALESCE/);
    else assert.match(sql, /IS NOT DISTINCT FROM/);
  }
  for (const mode of ["distinct", "all"] as const) {
    const nodes: GraphNode[] = [
      ...graph().nodes.slice(0, -1),
      {
        id: "same",
        op: "select",
        input: "b",
        columns: [{ column: "b", as: "a" }, { column: "org" }],
      },
      { id: "combined", op: "union", inputs: ["a", "same"], mode },
      {
        id: "filled",
        op: "derive",
        input: "combined",
        columns: { value: { expr: { kind: "coalesce", args: [col("a"), lit(99)] } } },
      },
    ];
    await run(unit("guarded", nodes, "filled"));
    await run(
      unit(
        "rollup",
        [
          ...nodes,
          {
            id: "total",
            op: "aggregate",
            input: "filled",
            group_by: [],
            measures: { n: { op: "sum", column: "value" }, groups: { op: "count" } },
          },
        ],
        "total",
      ),
    );
  }
  const u = graph();
  u.nodes.push(
    {
      id: "moving",
      op: "window",
      input: "both",
      partition_by: [],
      order_by: [{ column: "org", direction: "asc" }],
      functions: {
        last: { fn: "last_value", column: "b" },
        first: { fn: "first_value", column: "a" },
        running: { fn: "sum", column: "a", frame: "running" },
        prev: { fn: "lag", column: "a" },
      },
    },
    {
      id: "read",
      op: "derive",
      input: "moving",
      columns: { value: { expr: { kind: "coalesce", args: [col("prev"), lit(9)] } } },
    },
  );
  u.output = "read";
  const { sql } = await run(u);
  assert.match(sql, /UNBOUNDED FOLLOWING/);
  assert.match(sql, /CURRENT ROW/);
});

test("an empty global rollup cannot re-expose a masked count through a later projection", async () => {
  const nodes: GraphNode[] = [
    ...graph(fixed, fixed).nodes.slice(0, 2),
    { op: "filter", id: "empty", input: "a", predicate: eq(col("org"), lit("C")) },
    {
      op: "aggregate",
      id: "total",
      input: "empty",
      group_by: [],
      measures: { n: { op: "count" } },
    },
    { op: "select", id: "shown", input: "total", columns: [{ column: "n", as: "display" }] },
  ];
  await compareSql({
    ...ctx,
    unit: unit("empty_aggregate", nodes, "shown"),
    clock: { kind: "point", at: "2026-11" },
  });
});

test("full join on protected counts cannot publish the left key when the right relation is empty", async () => {
  const u = graph(at, at, { on: [{ left: "a", right: "b" }], right_prefix: "r_" });
  const right = u.nodes.find((n) => n.id === "raw_b")!;
  if (right.op !== "scan") assert.fail();
  right.time = { mode: "at", point: { kind: "literal_month", value: "2026-09" } };
  const { sql, rows } = await compareSql({
    ...ctx,
    unit: u,
    clock: { kind: "point", at: "2026-11" },
  });
  assert.match(sql, /AS result\nORDER BY/);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row) => row.a?.suppressed && row.a.value === null));
});

test("regrouping a protected count produces a local flag for the key and keeps supported counts", async () => {
  const u = unit(
    "regroup",
    [
      ...graph(at, at).nodes.slice(0, 2),
      {
        op: "aggregate",
        id: "again",
        input: "a",
        group_by: ["a"],
        measures: { groups_n: { op: "count" } },
      },
    ],
    "again",
  );
  const step = check(u).output;
  const keyFlag = step.type.columns.a!.suppression_flags?.[0];
  assert.ok(keyFlag && step.suppression?.flags.some((f) => f.name === keyFlag));
  const { rows } = await compareSql({ ...ctx, unit: u, clock: { kind: "point", at: "2026-11" } });
  assert.deepEqual(
    rows.map((r) => r.a),
    [{ value: 2 }, { value: null, suppressed: true }],
  );
  assert.equal(rows[0]!.groups_n?.value, 2);
});

test("support requires a non-null value on both sides of an OR predicate", async () => {
  const src = source("data_a", 4);
  const { sql, rows } = await compareSql({
    ...ctx,
    catalog: defineCatalog({ sources: { data_a: src } }),
    clock: { kind: "point", at: "2026-11" },
    unit: unit(
      "support",
      [
        { op: "scan", id: "s", source: "data_a", time: at },
        {
          op: "aggregate",
          id: "summary",
          input: "s",
          group_by: [],
          measures: {
            n: {
              op: "count",
              column: "org",
              where: {
                kind: "binary",
                op: "or",
                left: { kind: "unary", op: "is_null", arg: col("org") },
                right: eq(col("org"), lit("A")),
              },
            },
          },
        },
      ],
      "summary",
    ),
  });
  assert.match(sql, /\(i.org IS NULL OR i.org = 'A'\) AND i.org IS NOT NULL/);
  assert.deepEqual(rows[0]!.n, { value: null, suppressed: true });
});
