import assert from "node:assert/strict";
import { afterAll, describe, test } from "bun:test";
import { defineCatalog } from "../src/engine/catalog.ts";
import {
  DIAGNOSTIC_CODES,
  KernelError,
  type DiagnosticCode,
  type KernelDiagnostic,
} from "../src/protocol/types.ts";
import { compileGraph } from "../src/engine/compiler.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { executeUnit } from "../src/engine/executor.ts";
import { orgClauseAdmits } from "../src/engine/source_read.ts";
import { parseExpr } from "../src/engine/expr_parser.ts";
import { checkDrillPlan, typeCheck } from "../src/engine/type_checker.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import type { AnalysisUnit, Expr, GraphNode } from "../src/engine/ir.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import type { OrgClause, AnalysisViewer } from "../src/engine/types.ts";
import {
  buildFixture,
  catalogFor,
  clock,
  col,
  eq,
  lit,
  orgHealthUnit,
  plain,
  shift,
  unit,
  VIEWERS,
  ytdTurnoverUnit,
} from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());

const NOV: ClockSpec = { kind: "point", at: "2026-11" };
const seen = new Set<DiagnosticCode>();

function check(
  u: AnalysisUnit,
  viewer: AnalysisViewer = VIEWERS.all,
  extra: { clock?: ClockSpec; params?: Record<string, unknown> } = {},
) {
  return typeCheck({
    unit: u,
    catalog: fx.catalog,
    registry: new UnitRegistry(),
    viewer,
    clock: extra.clock ?? NOV,
    manifest: fx.manifest,
    params: extra.params,
  });
}

function expectCode(
  result: { ok: true } | { ok: false; diagnostics: KernelDiagnostic[] },
  code: DiagnosticCode,
  nodeId?: string,
) {
  assert.equal(result.ok, false, `expected ${code}`);
  if (result.ok) return;
  const hit = result.diagnostics.find(
    (d) => d.code === code && (nodeId === undefined || d.node_id === nodeId),
  );
  assert.ok(
    hit,
    `expected ${code}${nodeId ? ` at ${nodeId}` : ""}, got ${JSON.stringify(result.diagnostics)}`,
  );
  assert.ok(/[一-鿿]/.test(hit.message), "message must be actionable Chinese");
  assert.ok(hit.suggestion.length > 0);
  seen.add(code);
}

function expectOk(result: { ok: boolean; diagnostics?: KernelDiagnostic[] }) {
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
}

function caught(fn: () => unknown): { ok: false; diagnostics: KernelDiagnostic[] } {
  try {
    fn();
  } catch (error) {
    if (error instanceof KernelError) return { ok: false, diagnostics: error.diagnostics };
    throw error;
  }
  assert.fail("expected a KernelError");
}

const scan = (
  id: string,
  source: string,
  time: GraphNode & { op: "scan" } extends { time: infer T } ? T : never = {
    mode: "at",
    point: clock,
  },
): GraphNode => ({
  id,
  op: "scan",
  source,
  time,
});
const agg = (
  id: string,
  input: string,
  group_by: string[],
  measures: Record<string, object>,
): GraphNode => ({ id, op: "aggregate", input, group_by, measures }) as GraphNode;
const count = { n: { op: "count" } };
const filter = (id: string, input: string, predicate: Expr): GraphNode => ({
  id,
  op: "filter",
  input,
  predicate,
});

describe("graph and reference diagnostics", () => {
  test("structural errors: duplicate ids, unknown sources, params, types, clocks", () => {
    expectCode(
      check(unit("dup", [scan("a", "staff_snapshot"), scan("a", "promotions")], "a")),
      "GRAPH_INVALID",
    );
    expectCode(check(unit("unk", [scan("a", "payroll")], "a")), "REFERENCE_UNKNOWN", "a");
    expectCode(
      check(
        unit(
          "p",
          [
            scan("a", "promotions", { mode: "at", point: { kind: "param_ref", param: "as_of" } }),
            agg("b", "a", [], count),
          ],
          "b",
          {
            params: [{ name: "as_of", type: "date", title: "截止日" }],
          },
        ),
      ),
      "PARAM_INVALID",
    );
    expectCode(
      check(
        unit(
          "t",
          [
            scan("a", "staff_snapshot"),
            {
              id: "b",
              op: "derive",
              input: "a",
              columns: {
                x: { expr: { kind: "binary", op: "+", left: col("employee_type"), right: lit(1) } },
              },
            },
            agg("c", "b", [], { s: { op: "sum", column: "x" } }),
          ],
          "c",
        ),
      ),
      "TYPE_MISMATCH",
      "b",
    );
    expectCode(
      check(
        unit("clk", [scan("a", "staff_snapshot"), agg("b", "a", [], count)], "b"),
        VIEWERS.all,
        {
          clock: { kind: "range", from: "2026-12", to: "2026-01", grain: "month" },
        },
      ),
      "CLOCK_INVALID",
    );
  });

  test("scan bindings cannot be event-relative", () => {
    const u = unit(
      "ev",
      [
        scan("a", "promotions", {
          mode: "at",
          point: { kind: "event_col", column: "promotion_date" },
        }),
        agg("b", "a", [], count),
      ],
      "b",
    );
    expectCode(check(u), "TIME_BINDING_INVALID", "a");
  });

  test("colliding right-side columns require a prefix", () => {
    const u = unit(
      "conflict",
      [
        scan("a", "staff_snapshot"),
        scan("b", "promotions", { mode: "all_history" }),
        {
          id: "j",
          op: "join",
          left: "a",
          right: "b",
          join_type: "inner",
          on: [{ left: "employee_id", right: "employee_id" }],
          org_attribution: { mode: "left" },
        },
        agg("c", "j", [], count),
      ],
      "c",
    );
    expectCode(check(u), "COLUMN_CONFLICT", "j");
  });

  test("catalog role semantics are validated at load", () => {
    const paths = fx.paths;
    const base = catalogFor(paths);
    const survival = base.sources.employment_survival!;
    expectCode(
      caught(() =>
        defineCatalog({
          sources: {
            ...base.sources,
            employment_survival: {
              ...survival,
              columns: {
                ...survival.columns,
                department_id: { scalar: "string", title: "当前部门" },
              },
            },
          },
        }),
      ),
      "CATALOG_INVALID",
    );
    expectCode(
      caught(() =>
        defineCatalog({
          sources: {
            ...base.sources,
            enps_survey: { ...base.sources.enps_survey!, privacy_tier: "governed_business" },
          },
        }),
      ),
      "CATALOG_INVALID",
    );
    const snap = base.sources.staff_snapshot!;
    expectCode(
      caught(() =>
        defineCatalog({
          sources: {
            ...base.sources,
            staff_snapshot: {
              ...snap,
              columns: {
                ...snap.columns,
                employee_id: { ...snap.columns.employee_id!, pii: true },
              },
            },
          },
        }),
      ),
      "CATALOG_INVALID",
    );
  });
});

describe("axiom 1: identity and pseudonym soundness", () => {
  test("PII stays outside analysis even when a roster can show it", () => {
    const u = unit(
      "pii",
      [scan("a", "staff_snapshot"), agg("b", "a", ["employee_name"], count)],
      "b",
    );
    expectCode(check(u), "PII_UNAUTHORIZED", "b");
    const admitted = check(
      unit("people", [scan("a", "staff_snapshot"), agg("b", "a", [], count)], "b"),
    );
    assert.ok(admitted.ok);
    const plan = checkDrillPlan(admitted.checked, VIEWERS.admin, "b", "n");
    assert.ok(plan.ok && plan.checked.fields.has("employee_name"));
  });

  test("pseudonyms never reach outputs, final groupings, sorts or value predicates", () => {
    const rows = unit("rows", [scan("a", "promotions", { mode: "all_history" })], "a");
    expectCode(check(rows), "IDENTITY_LEAK_FORBIDDEN", "a");
    const grouped = unit(
      "grouped",
      [scan("a", "promotions", { mode: "all_history" }), agg("b", "a", ["employee_id"], count)],
      "b",
    );
    expectCode(check(grouped), "IDENTITY_LEAK_FORBIDDEN", "b");
    const sorted = unit(
      "sorted",
      [
        scan("a", "promotions", { mode: "all_history" }),
        agg("b", "a", ["org_name"], count),
        {
          id: "c",
          op: "sort_limit",
          input: "a",
          order_by: [{ column: "employee_id", direction: "asc" }],
          limit: 3,
        },
      ],
      "b",
    );
    expectCode(check(sorted), "IDENTITY_LEAK_FORBIDDEN", "c");
    const probe = unit(
      "probe",
      [
        scan("a", "staff_snapshot"),
        filter("b", "a", eq(col("employee_id"), lit("E0001"))),
        agg("c", "b", [], count),
      ],
      "c",
    );
    expectCode(check(probe), "IDENTITY_LEAK_FORBIDDEN", "b");
  });

  test("pseudonyms remain usable for joins, partitions, distinct counts and null checks", () => {
    const u = unit(
      "allowed",
      [
        scan("a", "staff_snapshot"),
        scan("p", "promotions", { mode: "all_history" }),
        {
          id: "d",
          op: "dedupe",
          input: "p",
          partition_by: ["employee_id"],
          order_by: [{ column: "promotion_date", direction: "desc" }],
          keep: "first",
        },
        {
          id: "w",
          op: "window",
          input: "a",
          partition_by: ["manager_id"],
          order_by: [{ column: "management_level", direction: "asc" }],
          functions: { rank_in_team: { fn: "rank" } },
        },
        {
          id: "j",
          op: "join",
          left: "w",
          right: "d",
          join_type: "semi",
          on: [{ left: "employee_id", right: "employee_id" }],
        },
        filter("f", "j", { kind: "unary", op: "is_not_null", arg: col("manager_id") }),
        agg("g", "f", ["org_name"], { people: { op: "count_distinct", column: "employee_id" } }),
      ],
      "g",
    );
    expectOk(check(u));
  });
});

const pulse = (
  id: string,
  group_by: string[],
  measures: Record<string, object>,
  extra: Record<string, unknown> = {},
): GraphNode =>
  ({
    id,
    op: "survey_summarize",
    source: "enps_survey",
    time: { mode: "latest_on_or_before", point: clock },
    group_by,
    measures,
    ...extra,
  }) as GraphNode;
const ENPS_MEASURES = {
  respondents: { op: "count_distinct", column: "response_id" },
  promoters: {
    op: "count",
    where: { kind: "binary", op: "gte", left: col("score"), right: lit(9) },
  },
  detractors: {
    op: "count",
    where: { kind: "binary", op: "lte", left: col("score"), right: lit(6) },
  },
};
const enpsScore: GraphNode = {
  id: "d",
  op: "derive",
  input: "a",
  columns: {
    enps: {
      expr: {
        kind: "binary",
        op: "safe_div",
        left: {
          kind: "binary",
          op: "*",
          left: { kind: "binary", op: "-", left: col("promoters"), right: col("detractors") },
          right: lit(100),
        },
        right: col("respondents"),
      },
    },
  },
};

describe("axiom 2: anonymous domain isolation", () => {
  const join = (right: string, l: string, r: string): GraphNode => ({
    id: "j",
    op: "join",
    left: "s",
    right,
    join_type: "inner",
    on: [{ left: l, right: r }],
    right_prefix: "e_",
    org_attribution: { mode: "left" },
  });
  test("anonymous cohorts never meet per-person rows, whatever the key", () => {
    for (const [l, r] of [
      ["department_id", "employee_id"],
      ["department_id", "department_id"],
    ] as const) {
      const u = unit(
        "leak",
        [pulse("s", ["department_id"], count), scan("e", "staff_snapshot"), join("e", l, r)],
        "j",
      );
      expectCode(check(u), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "j");
    }
    const unioned = unit(
      "leak_union",
      [
        pulse("s", ["department_id"], count),
        scan("e", "staff_snapshot"),
        { id: "u", op: "union", inputs: ["s", "e"], mode: "all" },
      ],
      "u",
    );
    expectCode(check(unioned), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "u");
    const attached = unit(
      "leak_attach",
      [
        pulse("s", ["department_id"], count),
        {
          id: "v",
          op: "attach_survival",
          input: "s",
          source: "employment_survival",
          time: { mode: "at", point: clock },
          entity_col: "department_id",
        },
      ],
      "v",
    );
    expectCode(check(attached), "ANONYMOUS_ENTITY_JOIN_FORBIDDEN", "v");
  });

  test("shared non-personal keys join cleanly at the cohort layer", () => {
    const u = unit(
      "legal",
      [
        pulse("s", ["department_id"], count),
        scan("e", "staff_snapshot"),
        agg("hc", "e", ["department_id"], {
          headcount: { op: "count_distinct", column: "employee_id", quantity: "stock" },
        }),
        join("hc", "department_id", "department_id"),
      ],
      "j",
    );
    expectOk(check(u));
    expectOk(check(orgHealthUnit()));
  });
});

describe("axiom 3: two-tier anti-differencing", () => {
  const filtered = (where: Expr) =>
    unit("f", [pulse("a", ["department_id"], count, { where })], "a");
  const or = (left: Expr, right: Expr): Expr => ({ kind: "binary", op: "or", left, right });
  test("only equality and enumeration filters on safe dimensions are allowed", () => {
    const forbidden: Expr[] = [
      { kind: "binary", op: "neq", left: col("department_id"), right: lit("D10") },
      { kind: "unary", op: "not", arg: eq(col("department_id"), lit("D10")) },
      or(eq(col("org_name"), lit("Org A")), {
        kind: "binary",
        op: "gt",
        left: col("score"),
        right: lit(5),
      }),
      or(eq(col("org_name"), lit("Org A")), eq(col("department_id"), lit("D20"))),
      eq(col("tenure_band"), lit("0-1y")),
    ];
    for (const p of forbidden)
      expectCode(check(filtered(p)), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "a");
    expectOk(
      check(
        filtered({
          kind: "binary",
          op: "and",
          left: { kind: "in_set", arg: col("department_id"), values: [lit("D10"), lit("D11")] },
          right: {
            kind: "binary",
            op: "gte",
            left: col("wave_date"),
            right: { kind: "time_eval", time: shift(clock, -12, "month") },
          },
        }),
      ),
    );
    expectOk(
      check(filtered(or(eq(col("org_name"), lit("Org A")), eq(col("org_name"), lit("Org B"))))),
    );
  });

  test("conditional measures cannot re-slice anonymous cells even via derived answers", () => {
    const u = unit(
      "sub_cell",
      [
        pulse("a", ["org_name"], {
          n: { op: "count", where: eq(col("department_id"), lit("D12")) },
        }),
      ],
      "a",
    );
    expectCode(check(u), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "a");
    const derivedBypass = unit(
      "derived_sub_cell",
      [
        pulse(
          "a",
          ["org_name"],
          { n: { op: "count", where: eq(col("dept_flag"), lit(1)) } },
          {
            answer_derive: {
              dept_flag: {
                expr: {
                  kind: "case_when",
                  branches: [{ when: eq(col("department_id"), lit("D12")), result: lit(1) }],
                  else: lit(0),
                },
                quantity: "flow",
              },
            },
          },
        ),
      ],
      "a",
    );
    expectCode(check(derivedBypass), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "a");
  });

  test("grouping is limited to safe dimensions and waves", () => {
    expectCode(
      check(unit("g", [pulse("a", ["tenure_band"], count)], "a")),
      "STRICT_ANONYMOUS_GROUP_FORBIDDEN",
      "a",
    );
    expectOk(
      check(
        unit(
          "g",
          [pulse("a", ["wave_date", "department_id"], count, { time: { mode: "all_history" } })],
          "a",
        ),
      ),
    );
  });

  test("anonymous rows are never readable outside survey_summarize", () => {
    const u = unit("raw", [scan("s", "enps_survey", { mode: "all_history" })], "s");
    expectCode(check(u), "STRICT_ANONYMOUS_FILTER_FORBIDDEN", "s");
  });

  test("aggregated cohorts never meet raw entity rows", () => {
    const u = unit(
      "mixed",
      [
        scan("e", "staff_snapshot"),
        agg("a", "e", ["department_id"], count),
        {
          id: "j",
          op: "join",
          left: "e",
          right: "a",
          join_type: "left",
          on: [{ left: "department_id", right: "department_id" }],
          right_prefix: "a_",
        },
      ],
      "j",
    );
    expectCode(check(u), "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN", "j");
  });
});

describe("axiom 4: dual-layer transfer-safe organization RLS", () => {
  const attach = (input: string, entity_col = "employee_id", source = "employment_survival") =>
    ({
      id: "v",
      op: "attach_survival",
      input,
      source,
      time: { mode: "at", point: clock },
      entity_col,
      right_prefix: "x_",
    }) as GraphNode;
  test("the global survival stream is only reachable from an RLS-scoped entity anchor", () => {
    expectCode(
      check(unit("alone", [scan("v", "employment_survival")], "v")),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "v",
    );
    const promo = scan("p", "promotions", { mode: "all_history" });
    const distinct = agg("a", "v", [], { n: { op: "count_distinct", column: "employee_id" } });
    const anchored = (...nodes: GraphNode[]) => unit("j", [promo, ...nodes, distinct], "a");
    expectCode(
      check(anchored(agg("c", "p", ["org_name"], count), attach("c", "org_name"))),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "v",
    );
    expectCode(check(anchored(attach("p", "org_name"))), "SURVIVAL_REQUIRES_SCOPED_ANCHOR", "v");
    expectCode(
      check(anchored(attach("p", "employee_id", "staff_snapshot"))),
      "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
      "v",
    );
    expectOk(check(anchored(attach("p"))));
  });

  test("scoped scans filter at the boundary and an empty grant yields no rows", async () => {
    const u = unit(
      "orgs",
      [
        scan("a", "staff_snapshot"),
        agg("b", "a", ["org_name"], { n: { op: "count_distinct", column: "employee_id" } }),
      ],
      "b",
    );
    const run = (viewer: AnalysisViewer) =>
      executeUnit({
        instance: fx.instance,
        unit: u,
        catalog: fx.catalog,
        registry: new UnitRegistry(),
        viewer,
        clock: NOV,
        manifest: fx.manifest,
      });
    const deptA = await run(VIEWERS.deptA);
    assert.ok(deptA.ok);
    assert.deepEqual(deptA.ok && plain(deptA.result.rows).map((r) => r.org_name), ["Org A"]);
    assert.match(
      deptA.ok ? deptA.result.sql : "",
      /strpos\(s\."dept_path", '\/' \|\| \$\d+ \|\| '\/'\) > 0/,
    );
    assert.doesNotMatch(deptA.ok ? deptA.result.sql : "", /\/1\/10\//);
    const none = await run({
      ...VIEWERS.deptA,
      viewer_id: "nobody",
      org_clauses: [{ orgs: [], dept_ids: [] }],
    });
    assert.ok(none.ok);
    assert.deepEqual(none.ok && none.result.rows, []);
  });

  test("the latest-period anchor sees only the rows the viewer may read", async () => {
    // Org B publishes a newer month and wave than Org A, under a source predicate that would
    // otherwise be the only filter on the anchor.
    await fx.query(
      `CREATE TABLE late_staff AS SELECT * FROM (VALUES
        (DATE '2026-09-01', 'A1', 'Org A', 'D10', '/1/10/'),
        (DATE '2026-10-01', 'A1', 'Org A', 'D10', '/1/10/'),
        (DATE '2026-10-01', 'A2', 'Org A', 'D10', '/1/10/'),
        (DATE '2026-11-01', 'B1', 'Org B', 'D20', '/1/20/')
      ) AS t(snapshot_month, employee_id, org_name, department_id, dept_path)`,
    );
    const { staff_snapshot: staff, ...others } = fx.catalog.sources;
    const { default_predicate: _predicate, ...rest } = staff!;
    const pick = (...names: string[]) =>
      Object.fromEntries(names.map((n) => [n, staff!.columns[n]!]));
    const catalog = defineCatalog({
      sources: {
        ...others,
        staff_snapshot: {
          ...rest,
          table_ref: "late_staff",
          columns: pick("snapshot_month", "employee_id", "org_name", "department_id", "dept_path"),
        },
      },
    });
    const u = unit(
      "latest_by_org",
      [
        scan("a", "staff_snapshot", { mode: "latest_on_or_before", point: clock }),
        agg("b", "a", ["snapshot_month", "org_name"], {
          n: { op: "count_distinct", column: "employee_id" },
        }),
      ],
      "b",
    );
    const latest = async (...org_clauses: OrgClause[]) => {
      const r = await executeUnit({
        instance: fx.instance,
        unit: u,
        catalog,
        registry: new UnitRegistry(),
        viewer: { ...VIEWERS.all, org_clauses },
        clock: NOV,
        manifest: fx.manifest,
      });
      if (!r.ok) assert.fail(JSON.stringify(r.diagnostics));
      return plain(r.result.rows);
    };
    const orgA = [{ snapshot_month: "2026-10-01", org_name: "Org A", n: 2 }];
    const orgB = [{ snapshot_month: "2026-11-01", org_name: "Org B", n: 1 }];
    assert.deepEqual(await latest({ orgs: ["Org A"], dept_ids: [] }), orgA);
    assert.deepEqual(await latest({ orgs: [], dept_ids: ["10"] }), orgA);
    assert.deepEqual(await latest({ orgs: [], dept_ids: ["20"] }), orgB);
    assert.deepEqual(await latest(), orgB);
    assert.deepEqual(
      await latest({ orgs: ["Org A"], dept_ids: [] }, { orgs: [], dept_ids: ["20"] }),
      [],
    );
  });

  test("malformed department grants are refused before anything is read", () => {
    const u = unit("probe", [scan("a", "staff_snapshot"), agg("b", "a", ["org_name"], count)], "b");
    const under = (clause: Partial<OrgClause>) =>
      check(u, { ...VIEWERS.all, org_clauses: [{ orgs: [], dept_ids: [], ...clause }] });
    for (const dept_id of ["", "/", "1/10", "/1/10/"])
      expectCode(under({ dept_ids: [dept_id] }), "PARAM_INVALID");
    // One bad grant refuses the viewer even beside valid ones.
    expectCode(under({ dept_ids: ["10", "/1/10/"] }), "PARAM_INVALID");
    assert.ok(under({ dept_ids: ["10"] }).ok);
  });

  test("every column above the granted organization level is unreadable across an entity left join", () => {
    const { staff_snapshot: staff, ...others } = fx.catalog.sources;
    const catalogWith = (org_scope: object) =>
      defineCatalog({
        sources: {
          ...others,
          staff_snapshot: {
            ...staff!,
            org_scope: { ...staff!.org_scope!, ...org_scope },
            columns: {
              ...staff!.columns,
              group_name: { scalar: "string", title: "集团" },
              legal_entity: { scalar: "string", title: "法人主体" },
            },
          },
        },
      });
    const reads = (catalog: ReturnType<typeof catalogWith>, column: string, clause: OrgClause) => {
      const r = typeCheck({
        unit: unit(
          "moved",
          [
            scan("a", "staff_snapshot"),
            scan("now", "staff_snapshot"),
            {
              id: "j",
              op: "join",
              left: "a",
              right: "now",
              join_type: "left",
              on: [{ left: "employee_id", right: "employee_id" }],
              right_prefix: "now_",
              org_attribution: { mode: "left" },
            },
            agg("b", "j", [`now_${column}`], count),
          ],
          "b",
        ),
        catalog,
        registry: new UnitRegistry(),
        viewer: { ...VIEWERS.all, org_clauses: [clause] },
        clock: NOV,
        manifest: fx.manifest,
      });
      if (!r.ok)
        assert.deepEqual(
          [...new Set(r.diagnostics.map((d) => d.code))],
          ["ORG_ATTRIBUTION_AMBIGUOUS"],
        );
      return r.ok;
    };
    const byOrg: OrgClause = { orgs: ["Org A"], dept_ids: [] };
    const byDept: OrgClause = { orgs: [], dept_ids: ["10"] };
    const levels = catalogWith({
      hierarchy: ["group_name", "org_name", "department_id"],
      coarser_columns: ["legal_entity"],
    });
    for (const [column, orgReads, deptReads] of [
      ["group_name", false, false],
      ["legal_entity", false, false],
      ["org_name", true, false],
      ["department_id", true, true],
      ["job_level", true, true],
    ] as const) {
      assert.equal(reads(levels, column, byOrg), orgReads, `${column} under an org grant`);
      assert.equal(reads(levels, column, byDept), deptReads, `${column} under a dept grant`);
    }
    // Without a department level the whole hierarchy lies above a department grant.
    const coarse = catalogWith({ hierarchy: ["group_name", "org_name"] });
    assert.equal(reads(coarse, "group_name", byDept), false);
    assert.throws(() => catalogWith({ coarser_columns: ["missing"] }), KernelError);
  });

  test("a department id matches whole path segments and clauses intersect per row", async () => {
    const u = unit(
      "orgs_by_id",
      [
        scan("a", "staff_snapshot"),
        agg("b", "a", ["org_name"], { n: { op: "count_distinct", column: "employee_id" } }),
      ],
      "b",
    );
    const orgs = async (...org_clauses: OrgClause[]) => {
      const r = await executeUnit({
        instance: fx.instance,
        unit: u,
        catalog: fx.catalog,
        registry: new UnitRegistry(),
        viewer: { ...VIEWERS.all, viewer_id: "by_id", org_clauses },
        clock: NOV,
        manifest: fx.manifest,
      });
      assert.ok(r.ok, JSON.stringify(r));
      return { sql: r.result.sql, names: plain(r.result.rows).map((row) => row.org_name) };
    };
    const dept = (...dept_ids: string[]) => ({ orgs: [], dept_ids });
    const org = (...names: string[]) => ({ orgs: names, dept_ids: [] });
    const d10 = await orgs(dept("10"));
    assert.deepEqual(d10.names, ["Org A"]);
    assert.match(d10.sql, /strpos\(s\."dept_path", '\/' \|\| \$\d+ \|\| '\/'\) > 0/);
    assert.doesNotMatch(d10.sql, /'\/10\/'/);
    // `2` and `0` occur inside `20`, `21` and `10` but are no segment of any path.
    assert.deepEqual((await orgs(dept("2", "0"))).names, []);
    assert.deepEqual((await orgs(dept("21"))).names, ["Org B"]);
    assert.deepEqual((await orgs(org("Org A", "Org B"), dept("20"))).names, ["Org B"]);
    assert.deepEqual((await orgs(org("Org B"), dept("10"))).names, []);
    assert.deepEqual((await orgs(org("Org A"), org("Org B"))).names, []);
    for (const [path, admitted] of [
      ["/1/10/", true],
      ["/1/10/11/", true],
      ["/1/102/", false],
      ["/1/210/", false],
      ["10", false],
    ] as const)
      assert.equal(orgClauseAdmits(dept("10"), "Org A", path), admitted, path);
    assert.equal(orgClauseAdmits(dept("10"), "Org A", null), false);
    assert.equal(orgClauseAdmits(org("Org A"), "Org A", null), true);
  });
});

describe("axiom 5: multi-temporal org attribution", () => {
  const u = (attribution?: "left" | "right") =>
    unit(
      "attr",
      [
        scan("p", "promotions", { mode: "all_history" }),
        scan("s", "staff_snapshot"),
        {
          id: "j",
          op: "join",
          left: "p",
          right: "s",
          join_type: "left",
          on: [{ left: "employee_id", right: "employee_id" }],
          right_prefix: "now_",
          ...(attribution ? { org_attribution: { mode: attribution } } : {}),
        },
        agg("a", "j", ["org_name"], { n: { op: "count_distinct", column: "employee_id" } }),
      ],
      "a",
    );
  test("joining two differently attributed branches requires an explicit choice", () => {
    expectCode(check(u()), "ORG_ATTRIBUTION_AMBIGUOUS", "j");
    expectOk(check(u("left")));
    const checked = check(u("right"));
    assert.ok(
      checked.ok &&
        checked.checked.nodes.find((n) => n.node.id === "j")!.type.org_context === "月末快照组织",
    );
  });
});

describe("axiom 6: column access, k-anonymity and additivity", () => {
  test("unauthorized columns are rejected at lookup across aggregations and filters", () => {
    const grouped = unit(
      "perf",
      [scan("a", "staff_snapshot"), agg("b", "a", ["perf_rating"], count)],
      "b",
    );
    expectCode(check(grouped, VIEWERS.noPerf), "ACCESS_UNAUTHORIZED", "b");
    expectOk(check(grouped, VIEWERS.all));
    const filteredOnly = unit(
      "perf_filter",
      [
        scan("a", "staff_snapshot"),
        filter("f", "a", eq(col("perf_rating"), lit("A"))),
        agg("b", "f", ["org_name"], count),
        { id: "s", op: "sort_limit", input: "b", order_by: [{ column: "n", direction: "desc" }] },
      ],
      "s",
    );
    expectCode(check(filteredOnly, VIEWERS.noPerf), "ACCESS_UNAUTHORIZED", "f");
  });

  test("k-anonymity is enforced at the survey membrane and propagates as suppression flags", () => {
    const checked = check(orgHealthUnit());
    assert.ok(checked.ok);
    const out = checked.checked.output.type;
    assert.equal(out.layer, "cohort");
    assert.ok(out.layer === "cohort" && out.k_anonymity === 5 && out.from_anonymous);
    const enps = checked.checked.nodes.find((n) => n.node.id === "enps_counts")!;
    assert.ok(enps.suppression?.flags.length);
    assert.deepEqual(
      checked.checked.output_columns.filter((c) => c.suppressible).map((c) => c.key),
      ["respondents", "promoters", "detractors", "enps"],
    );
  });

  test("stock sums across periods and rate sums or averages are rejected", () => {
    const quarter = { mode: "during" as const, from: shift(clock, -2, "month"), to: clock };
    const fte = (
      group: string[],
      time: typeof quarter | { mode: "at"; point: typeof clock } = quarter,
    ) =>
      unit(
        "fte",
        [
          scan("a", "staff_snapshot", time),
          agg("b", "a", group, { fte: { op: "sum", column: "fte" } }),
        ],
        "b",
      );
    expectCode(check(fte([])), "ADDITIVITY_VIOLATION", "b");
    expectOk(check(fte(["snapshot_month"])));
    expectOk(check(fte([], { mode: "at", point: clock })));
    const deduped = unit(
      "fte_latest",
      [
        scan("a", "staff_snapshot", quarter),
        {
          id: "d",
          op: "dedupe",
          input: "a",
          partition_by: ["employee_id"],
          order_by: [{ column: "snapshot_month", direction: "desc" }],
          keep: "first",
        },
        agg("b", "d", [], { fte: { op: "sum", column: "fte" } }),
      ],
      "b",
    );
    expectOk(check(deduped));
    const summedHeadcount = ytdTurnoverUnit();
    summedHeadcount.nodes = summedHeadcount.nodes.map((n) =>
      n.id === "avg_hc"
        ? { ...n, measures: { avg_headcount: { op: "sum", column: "headcount" } } }
        : n,
    ) as GraphNode[];
    expectCode(check(summedHeadcount), "ADDITIVITY_VIOLATION", "avg_hc");
    const avgRate = ytdTurnoverUnit();
    avgRate.nodes.push(agg("mean_rate", "rate", [], { r: { op: "avg", column: "turnover_rate" } }));
    avgRate.output = "mean_rate";
    expectCode(check(avgRate), "ADDITIVITY_VIOLATION", "mean_rate");
  });
});

describe("session pseudonyms", () => {
  test("session pseudonyms are salted per execution and consistent within one", async () => {
    const u = unit(
      "salted",
      [
        scan("a", "staff_snapshot"),
        {
          id: "m",
          op: "join",
          left: "a",
          right: "a",
          join_type: "inner",
          on: [{ left: "manager_id", right: "employee_id" }],
          right_prefix: "m_",
        },
        agg("n", "m", ["department_id"], { linked: { op: "count" } }),
      ],
      "n",
    );
    const checked = check(u);
    assert.ok(checked.ok);
    const conn = await fx.instance.connect();
    const execute = async (salt: string) => {
      const { main } = compileGraph(checked.checked, salt);
      const head = main.sql.slice(0, main.sql.lastIndexOf("SELECT o."));
      const keys = await conn.runAndReadAll(
        `${head}SELECT employee_id, manager_id FROM "a"`,
        main.params,
      );
      const totals = await conn.runAndReadAll(main.sql, main.params);
      return {
        keys: keys.getRowObjectsJson() as { employee_id: string; manager_id: string | null }[],
        linked: totals.getRowObjectsJson().reduce((s, r) => s + Number(r.linked), 0),
      };
    };
    try {
      const [a, b] = [await execute("salt-a"), await execute("salt-b")];
      assert.ok(a.keys.every((r) => /^[0-9a-f]{64}$/.test(r.employee_id)));
      const ids = (rows: typeof a.keys) => new Set(rows.map((r) => r.employee_id));
      assert.equal([...ids(a.keys)].filter((x) => ids(b.keys).has(x)).length, 0);
      const managed = a.keys.filter((r) => r.manager_id && ids(a.keys).has(r.manager_id));
      assert.ok(managed.length > 0);
      assert.equal(a.linked, managed.length);
      assert.equal(b.linked, a.linked);
    } finally {
      conn.closeSync();
    }
  });
});

describe("lifecycle diagnostics", () => {
  test("registered versions are immutable", () => {
    const registry = new UnitRegistry();
    registry.register(ytdTurnoverUnit());
    expectCode(
      caught(() => registry.register(ytdTurnoverUnit())),
      "LIFECYCLE_INVALID",
    );
  });
});

describe("select operator governance and execution", () => {
  test("projects and renames columns while preserving k-anonymity masking and vectorized clock", async () => {
    const u = unit(
      "select_enps",
      [
        pulse("a", ["department_id"], ENPS_MEASURES),
        enpsScore,
        {
          id: "s",
          op: "select",
          input: "d",
          columns: [
            { column: "department_id" },
            { column: "respondents" },
            { column: "enps", as: "enps_score" },
          ],
        },
      ],
      "s",
    );
    const res = await executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-09" },
      manifest: fx.manifest,
    });
    assert.ok(res.ok);
    if (!res.ok) return;
    assert.deepEqual(
      res.result.columns.map((c) => c.key),
      ["department_id", "respondents", "enps_score"],
    );
    const small = res.result.rows.find((r) => r.department_id?.value === "D12");
    assert.ok(small?.respondents?.suppressed && small.respondents.value === null);
    assert.ok(small?.enps_score?.suppressed && small.enps_score.value === null);
    assert.ok(res.result.meta.suppressed_cell_count >= 2);
  });

  test("renaming a pseudonym or filtering by an unauthorized column never bypasses governance", () => {
    const renameId = unit(
      "select_leak",
      [
        scan("a", "staff_snapshot"),
        { id: "s", op: "select", input: "a", columns: [{ column: "employee_id", as: "eid" }] },
      ],
      "s",
    );
    expectCode(check(renameId), "IDENTITY_LEAK_FORBIDDEN", "s");

    const dropPerf = unit(
      "select_taint",
      [
        scan("a", "staff_snapshot"),
        filter("f", "a", eq(col("perf_rating"), lit("S"))),
        { id: "s", op: "select", input: "f", columns: [{ column: "org_name" }] },
      ],
      "s",
    );
    expectCode(check(dropPerf, VIEWERS.noPerf), "ACCESS_UNAUTHORIZED", "f");

    const pii = unit(
      "select_pii",
      [
        scan("a", "staff_snapshot"),
        { id: "s", op: "select", input: "a", columns: [{ column: "employee_name" }] },
      ],
      "s",
    );
    expectCode(check(pii), "PII_UNAUTHORIZED", "s");
  });

  test("sorting by a k-protected measure masks suppressed cells before ordering (no ordering side-channel)", async () => {
    const u = unit(
      "sort_k_safe",
      [
        pulse("a", ["department_id"], ENPS_MEASURES),
        enpsScore,
        {
          id: "o",
          op: "sort_limit",
          input: "d",
          order_by: [{ column: "enps", direction: "desc" }],
        },
      ],
      "o",
    );
    const res = await executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-09" },
      manifest: fx.manifest,
    });
    assert.ok(res.ok);
    if (!res.ok) return;
    // D12 has <5 respondents; its suppressed enps must sort NULLS LAST rather than leaking above negative depts.
    assert.equal(res.result.rows.at(-1)?.department_id?.value, "D12");
    assert.ok(res.result.rows.at(-1)?.enps?.suppressed);
  });

  test("select after sort_limit preserves upstream ordering even across column renames", async () => {
    const u = unit(
      "sort_then_select",
      [
        scan("s", "staff_snapshot"),
        agg("a", "s", ["department_id"], {
          hc: { op: "count_distinct", column: "employee_id" },
        }),
        {
          id: "sl",
          op: "sort_limit",
          input: "a",
          order_by: [{ column: "hc", direction: "desc" }],
          limit: 3,
        },
        {
          id: "out",
          op: "select",
          input: "sl",
          columns: [{ column: "department_id" }, { column: "hc", as: "headcount" }],
        },
      ],
      "out",
    );
    const res = await executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      manifest: fx.manifest,
    });
    assert.ok(res.ok);
    if (!res.ok) return;
    const vals = res.result.rows.map((r) => Number(r.headcount?.value));
    assert.equal(vals.length, 3);
    assert.ok(vals[0]! >= vals[1]! && vals[1]! >= vals[2]!);

    const capped = {
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      manifest: fx.manifest,
    } as const;
    expectCode(await executeUnit({ ...capped, max_rows: 2 }), "RESULT_TOO_LARGE", "out");
    expectOk(await executeUnit({ ...capped, max_rows: 3 }));
  });
});

describe("protocol syntax", () => {
  test("malformed leaf SQL and hybrid steps fail with located syntax diagnostics", () => {
    expectCode(
      caught(() => parseExpr("leave_type = ", "f")),
      "SYNTAX_ERROR",
      "f",
    );
    expectCode(
      caught(() =>
        compileHybridUnit({
          steps: [
            { id: "a", op: "scan", source: "staff_snapshot", time: "at(clock)" },
            { id: "b", op: "aggregate", from: "a", measures: { n: "count(*)" } },
          ],
        }),
      ),
      "SYNTAX_ERROR",
      "b",
    );
  });

  test("closed ordered_values domain rejects out-of-domain filter literals", () => {
    const baseStaff = fx.catalog.sources.staff_snapshot!;
    const orderedCatalog = defineCatalog({
      sources: {
        ...fx.catalog.sources,
        staff_snapshot: {
          ...baseStaff,
          columns: {
            ...baseStaff.columns,
            job_level: {
              ...baseStaff.columns.job_level!,
              ordered_values: ["P5", "P6", "P7", "P8", "M1"],
            },
          },
        },
      },
    });
    const bad = compileHybridUnit({
      id: "bad_domain_filter",
      title: "非法枚举值筛选",
      version: "1",
      status: "draft",
      space: "personal",
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "job_level = 'P99'" },
        { id: "a", op: "aggregate", from: "f", by: ["org_name"], measures: { n: { op: "count" } } },
      ],
    });
    const res = typeCheck({
      unit: bad,
      catalog: orderedCatalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: { kind: "point", at: "2026-11" },
      manifest: fx.manifest,
    });
    expectCode(res, "DOMAIN_VIOLATION", "f");
  });
});

describe("diagnostic coverage", () => {
  test("every diagnostic code is proven by a negative test", () => {
    const missing = DIAGNOSTIC_CODES.filter((c) => !seen.has(c));
    assert.deepEqual(missing, []);
  });
});
