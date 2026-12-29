import assert from "node:assert/strict";
import { afterAll, describe, test } from "bun:test";
import { compileHybridUnit, formatHybridUnit } from "../src/engine/hybrid.ts";
import { defineCatalog } from "../src/engine/catalog.ts";
import { executeUnit, verifyAssertions, verifyInvariants } from "../src/engine/executor.ts";
import { extractPolicy } from "../src/engine/policy.ts";
import { KernelError } from "../src/protocol/types.ts";
import { logicDigest } from "../src/engine/digest.ts";
import { parsePolicy, type GovernancePolicy } from "../src/engine/policy_validate.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import { UnitRegistry } from "../src/engine/lifecycle.ts";
import type { ClockSpec } from "../src/protocol/clock.ts";
import { buildFixture, plain, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
afterAll(() => fx.cleanup());
const NOV: ClockSpec = { kind: "point", at: "2026-11" };

const errorCodes = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof KernelError) return error.diagnostics.map((d) => d.code);
    throw error;
  }
  return [];
};

describe("column_sets schema composition (catalog & policy)", () => {
  test("catalog and policy column_sets expand identically and keep logicDigest invariant", () => {
    const baseStaff = fx.catalog.sources.staff_snapshot!;
    const {
      org_name: orgCol,
      department_id: deptCol,
      dept_path: pathCol,
      ...otherStaffCols
    } = baseStaff.columns;

    const expandedCatalog = defineCatalog({
      column_sets: {
        org_cols: {
          org_name: { scalar: "string", title: "旧标题（会被覆盖）" },
          department_id: deptCol,
          dept_path: pathCol,
        },
      },
      sources: {
        staff_snapshot: {
          ...baseStaff,
          use: ["org_cols"],
          columns: {
            ...otherStaffCols,
            org_name: orgCol,
          },
        },
      },
    });
    const directCatalog = defineCatalog({ sources: { staff_snapshot: baseStaff } });
    assert.deepEqual(expandedCatalog, directCatalog);

    const reg = new UnitRegistry();
    const u = compileHybridUnit({
      id: "hc_check",
      title: "在职人数",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["org_name"],
          measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
        },
      ],
    });
    assert.equal(logicDigest(u, reg, expandedCatalog), logicDigest(u, reg, directCatalog));

    const directPolicy = extractPolicy(directCatalog);
    const sp = directPolicy.sources.staff_snapshot!;
    const {
      org_name: pOrg,
      department_id: pDept,
      dept_path: pPath,
      ...otherPolicyCols
    } = sp.columns;
    const expandedPolicy = parsePolicy({
      column_sets: {
        org_policy: { org_name: pOrg, department_id: pDept, dept_path: pPath },
      },
      sources: {
        staff_snapshot: {
          ...sp,
          use: ["org_policy"],
          columns: otherPolicyCols,
        },
      },
    });
    assert.deepEqual(expandedPolicy, directPolicy);
  });

  test("column_sets fails closed on unknown set, prototype keys, invalid unused set or non-array use", () => {
    const baseStaff = fx.catalog.sources.staff_snapshot!;
    assert.deepEqual(
      errorCodes(() =>
        defineCatalog({
          column_sets: { shared: { org_name: { scalar: "string", title: "组织" } } },
          sources: { staff_snapshot: { ...baseStaff, use: ["missing_set"] } },
        }),
      ),
      ["CATALOG_INVALID"],
    );
    assert.deepEqual(
      errorCodes(() =>
        defineCatalog({
          column_sets: {},
          sources: { staff_snapshot: { ...baseStaff, use: ["constructor"] } },
        }),
      ),
      ["CATALOG_INVALID"],
    );
    assert.deepEqual(
      errorCodes(() =>
        defineCatalog({
          column_sets: {
            unused_broken: { bad_col: { scalar: "not_a_scalar", title: "错列" } },
          },
          sources: { staff_snapshot: baseStaff },
        }),
      ),
      ["CATALOG_INVALID"],
    );
    assert.deepEqual(
      errorCodes(() =>
        parsePolicy({
          column_sets: {},
          sources: {
            staff_snapshot: { ...extractPolicy(fx.catalog).sources.staff_snapshot!, use: ["nope"] },
          },
        }),
      ),
      ["CATALOG_INVALID"],
    );
    // Reject `__proto__` own keys in `sources` and `columns` rather than mutating object prototypes.
    const protoCatalog = JSON.parse(
      `{"column_sets":{"s":{"org_name":{"scalar":"string","title":"组织"}}},"sources":{"__proto__":{"id":"x"}}}`,
    );
    assert.deepEqual(
      errorCodes(() => defineCatalog(protoCatalog)),
      ["CATALOG_INVALID"],
    );
  });
});

describe("ordered_values controlled vocabularies", () => {
  test("propagates to OutputColumn, sorts SQL output in declared business order, and preserves column metadata", async () => {
    const baseStaff = fx.catalog.sources.staff_snapshot!;
    // Intentionally non-alphabetical order (P7 before P5 before P6) to prove SQL follows ordered_values.
    const customOrder = ["P7", "P5", "P6", "P8", "P4"];
    const orderedCatalog = defineCatalog({
      sources: {
        staff_snapshot: {
          ...baseStaff,
          columns: {
            ...baseStaff.columns,
            job_level: {
              ...baseStaff.columns.job_level!,
              ordered_values: customOrder,
            },
          },
        },
      },
    });
    const registry = new UnitRegistry();
    const u = compileHybridUnit({
      id: "hc_by_level",
      title: "按职级在职人数",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["job_level"],
          measures: { hc: { op: "count_distinct", column: "employee_id", title: "在职人数" } },
        },
        { id: "d", op: "derive", from: "a", cols: { level_copy: "job_level" } },
        { id: "out", op: "select", from: "d", cols: ["job_level", "level_copy", "hc"] },
      ],
    });
    const res = await executeUnit({
      instance: fx.instance,
      unit: u,
      catalog: orderedCatalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(res.ok, JSON.stringify(!res.ok && res.diagnostics));
    const levelCol = res.result.columns.find((c) => c.key === "job_level");
    const copyCol = res.result.columns.find((c) => c.key === "level_copy");
    assert.deepEqual(levelCol?.ordered_values, customOrder);
    assert.deepEqual(copyCol?.ordered_values, customOrder);

    const observed = plain(res.result.rows).map((r) => r.job_level as string);
    const expected = customOrder.filter((v) => observed.includes(v));
    assert.deepEqual(observed.slice(0, expected.length), expected);
  });

  test("rejects ordered_values on non-string columns and duplicate entries", () => {
    const baseStaff = fx.catalog.sources.staff_snapshot!;
    assert.deepEqual(
      errorCodes(() =>
        defineCatalog({
          sources: {
            staff_snapshot: {
              ...baseStaff,
              columns: {
                ...baseStaff.columns,
                fte: { ...baseStaff.columns.fte!, ordered_values: ["1"] },
              },
            },
          },
        }),
      ),
      ["CATALOG_INVALID"],
    );
    assert.deepEqual(
      errorCodes(() =>
        defineCatalog({
          sources: {
            staff_snapshot: {
              ...baseStaff,
              columns: {
                ...baseStaff.columns,
                job_level: { ...baseStaff.columns.job_level!, ordered_values: ["P5", "P5"] },
              },
            },
          },
        }),
      ),
      ["CATALOG_INVALID"],
    );
    // `ColumnSpecSchema` itself rejects ordered_values on non-string columns in unused column_sets.
    assert.deepEqual(
      errorCodes(() =>
        defineCatalog({
          column_sets: {
            unused_bad: { n: { scalar: "number", title: "数值", ordered_values: ["a"] } },
          },
          sources: { staff_snapshot: baseStaff },
        }),
      ),
      ["CATALOG_INVALID"],
    );
  });
});

describe("dynamic grouping & call composition", () => {
  function buildComposableUnits() {
    const registry = new UnitRegistry();
    const headcount = compileHybridUnit({
      id: "hc_poly",
      title: "在职人数（可变粒度）",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["group_by"],
          measures: {
            hc: {
              op: "count_distinct",
              column: "employee_id",
              title: "在职人数",
              quantity: "stock",
            },
          },
        },
      ],
    });
    const leaves = compileHybridUnit({
      id: "leaves_poly",
      title: "年初至今离职人数（可变粒度）",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        {
          id: "s",
          op: "scan",
          source: "terminations",
          time: "during(start_of_year(clock), clock)",
        },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["group_by"],
          measures: {
            leavers: {
              op: "count_distinct",
              column: "employee_id",
              title: "离职人数",
              quantity: "flow",
            },
          },
        },
      ],
    });
    const ratio = compileHybridUnit({
      id: "turnover_poly",
      title: "离职占比（组合单元）",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        {
          id: "h",
          op: "call",
          unit_id: "hc_poly",
          version: "1",
          group_by: "group_by",
        },
        {
          id: "l",
          op: "call",
          unit_id: "leaves_poly",
          version: "1",
          group_by: "group_by",
        },
        {
          id: "j",
          op: "left_join",
          left: "h",
          right: "l",
          on: ["group_by"],
          org_attribution: "left",
        },
        {
          id: "r",
          op: "derive",
          from: "j",
          cols: {
            leave_ratio: { expr: "coalesce(leavers, 0) / hc", title: "离职占比", quantity: "rate" },
          },
        },
      ],
    });
    const companySummary = compileHybridUnit({
      id: "company_summary",
      title: "全司离职汇总（静态锁定空维度）",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        {
          id: "t",
          op: "call",
          unit_id: "turnover_poly",
          version: "1",
          group_by: [],
        },
      ],
    });
    registry.register(headcount);
    registry.register(leaves);
    registry.register(ratio);
    registry.register(companySummary);
    return { registry, headcount, leaves, ratio, companySummary };
  }

  test("serves company-wide ([]), by-org, multi-level call forwarding, static call binding, hybrid round-trip", async () => {
    const { registry, ratio, companySummary } = buildComposableUnits();

    // Hybrid round-trip stays exact.
    assert.deepEqual(compileHybridUnit(formatHybridUnit(ratio)), ratio);
    assert.deepEqual(compileHybridUnit(formatHybridUnit(companySummary)), companySummary);

    const byOrg = await executeUnit({
      group_by: ["org_name"],
      instance: fx.instance,
      unit: ratio,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(byOrg.ok, JSON.stringify(!byOrg.ok && byOrg.diagnostics));
    const orgRows = plain(byOrg.result.rows);
    assert.equal(orgRows.length, 2);
    const totalFromOrgs = orgRows.reduce((s, r) => s + Number(r.hc), 0);

    const overall = await executeUnit({
      instance: fx.instance,
      unit: ratio,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: [],
      require_aggregated: true,
    });
    assert.ok(overall.ok, JSON.stringify(!overall.ok && overall.diagnostics));
    assert.equal(overall.result.rows.length, 1);
    assert.equal(plain(overall.result.rows)[0]!.hc, totalFromOrgs);

    // Multi-level static binding (companySummary -> turnover_poly -> hc_poly + leaves_poly)
    const staticOverall = await executeUnit({
      instance: fx.instance,
      unit: companySummary,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(staticOverall.ok, JSON.stringify(!staticOverall.ok && staticOverall.diagnostics));
    assert.deepEqual(plain(staticOverall.result.rows), plain(overall.result.rows));
  });

  test("enforces every governance axiom on columns injected via group_by", async () => {
    const { registry, headcount } = buildComposableUnits();

    // 1. Withheld PII column injected via group_by -> PII_UNAUTHORIZED
    const pii = typeCheck({
      unit: headcount,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: ["employee_name"],
      require_aggregated: true,
    });
    assert.equal(pii.ok, false);
    assert.ok(pii.diagnostics.some((d) => d.code === "PII_UNAUTHORIZED"));

    // 2. Entity key injected via group_by -> K_ANONYMITY_ROW_OUTPUT_FORBIDDEN / IDENTITY_LEAK_FORBIDDEN
    const entityKey = typeCheck({
      unit: headcount,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: ["employee_id"],
      require_aggregated: true,
    });
    assert.equal(entityKey.ok, false);
    assert.ok(
      entityKey.diagnostics.some(
        (d) =>
          d.code === "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN" || d.code === "IDENTITY_LEAK_FORBIDDEN",
      ),
    );

    // 3. Unauthorized column injected via group_by -> ACCESS_UNAUTHORIZED
    const sens = typeCheck({
      unit: headcount,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.noPerf,
      clock: NOV,
      manifest: fx.manifest,
      group_by: ["perf_rating"],
      require_aggregated: true,
    });
    assert.equal(sens.ok, false);
    assert.ok(sens.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));

    // 4. Non-public dimension under k_anonymity > 0 triggers HAVING min_support drop!
    const kPolicy: GovernancePolicy = {
      sources: {
        ...extractPolicy(fx.catalog).sources,
        staff_snapshot: {
          ...extractPolicy(fx.catalog).sources.staff_snapshot!,
          k_anonymity: 5,
        },
      },
    };
    const kChecked = typeCheck({
      unit: headcount,
      catalog: fx.catalog,
      policy: kPolicy,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: ["job_level"],
      require_aggregated: true,
    });
    assert.ok(kChecked.ok);
    assert.equal(kChecked.checked.suppression.gates[0]?.having_min_support, true);

    const surveyPoly = compileHybridUnit({
      id: "survey_poly",
      title: "问卷可变切片",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        {
          id: "s",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          by: ["group_by"],
          measures: { n: { op: "count" } },
        },
      ],
    });
    const badSlice = typeCheck({
      unit: surveyPoly,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: ["tenure_band"],
      require_aggregated: true,
    });
    assert.equal(badSlice.ok, false);
    assert.ok(badSlice.diagnostics.some((d) => d.code === "STRICT_ANONYMOUS_GROUP_FORBIDDEN"));

    // 6. Internal column / duplicate / malformed identifier rejected at param validation
    for (const bad of [["__clock_label"], ["org_name", "org_name"], ["bad-col"], [123]]) {
      const res = typeCheck({
        unit: headcount,
        catalog: fx.catalog,
        registry,
        viewer: VIEWERS.all,
        clock: NOV,
        manifest: fx.manifest,
        group_by: bad as string[],
        require_aggregated: true,
      });
      assert.equal(res.ok, false, JSON.stringify(bad));
      assert.ok(res.diagnostics.some((d) => d.code === "PARAM_INVALID"));
    }

    const badExprUnit = compileHybridUnit({
      id: "bad_dim_in_filter",
      title: "分组轴不能用作参数",
      version: "1",
      status: "draft",
      space: "personal",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "org_name = param(group_by)" },
        { id: "a", op: "aggregate", from: "f", by: [], measures: { n: { op: "count" } } },
      ],
    });
    const badExpr = typeCheck({
      unit: badExprUnit,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(badExpr.ok, false);
    assert.ok(badExpr.diagnostics.some((d) => d.code === "REFERENCE_UNKNOWN"));
  });
});

describe("algebraic unit invariants", () => {
  test("verifies passing and failing row & table invariants, SQL 3VL null handling, and min_rows guard", async () => {
    const registry = new UnitRegistry();
    const u = compileHybridUnit({
      id: "inv_demo",
      title: "占比与不变量校验",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "by_org",
          op: "aggregate",
          from: "s",
          by: ["org_name"],
          measures: {
            hc: {
              op: "count_distinct",
              column: "employee_id",
              title: "在职人数",
              quantity: "stock",
            },
          },
        },
        {
          id: "tot",
          op: "aggregate",
          from: "s",
          by: [],
          measures: {
            total: {
              op: "count_distinct",
              column: "employee_id",
              title: "总人数",
              quantity: "stock",
            },
          },
        },
        { id: "j", op: "left_join", left: "by_org", right: "tot", on: [] },
        {
          id: "out",
          op: "derive",
          from: "j",
          cols: { share: { expr: "hc / total", title: "占比", quantity: "rate" } },
        },
      ],
      invariants: [
        {
          id: "share_bounded",
          description: "占比在 0..1 之间",
          clock: NOV,
          scope: "row",
          expr: "share >= 0 AND share <= 1 AND hc <= total",
        },
        {
          id: "shares_sum_one",
          description: "各组织占比之和为 1",
          clock: NOV,
          scope: "table",
          op: "sum",
          column: "share",
          expect: 1,
          tolerance: 1e-6,
        },
        {
          id: "has_two_orgs",
          description: "至少有 2 个组织",
          clock: NOV,
          scope: "table",
          op: "row_count",
          min: 2,
          max: 10,
        },
        {
          id: "impossible_row_law",
          description: "故意失败的行级不变量",
          clock: NOV,
          scope: "row",
          expr: "hc < 0",
        },
        {
          id: "impossible_sum",
          description: "故意失败的表级合计",
          clock: NOV,
          scope: "table",
          op: "sum",
          column: "share",
          expect: 2,
          tolerance: 0.01,
        },
        {
          id: "non_boolean_row_expr",
          description: "非布尔行级不变量必须失败",
          clock: NOV,
          scope: "row",
          expr: "hc",
        },
        {
          id: "cross_type_comparison",
          description: "跨类型比较必须报错而不是 JS 隐式强转通过",
          clock: NOV,
          scope: "row",
          expr: "org_name >= 0",
        },
        {
          id: "vacuous_all_null",
          description: "全行为 NULL 时拒绝空真通过",
          clock: NOV,
          scope: "row",
          expr: "(hc / 0) >= 0",
        },
      ],
    });
    // Hybrid round-trip preserves invariants when include_assertions is true, omits when false.
    assert.deepEqual(compileHybridUnit(formatHybridUnit(u)), u);
    assert.equal(formatHybridUnit(u, { include_assertions: false }).invariants, undefined);

    const verified = await verifyInvariants({
      instance: fx.instance,
      unit: u,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(verified.ok, JSON.stringify(!verified.ok && verified.diagnostics));
    const byId = new Map(verified.outcomes.map((o) => [o.id, o]));
    assert.equal(byId.get("share_bounded")?.passed, true);
    assert.equal(byId.get("shares_sum_one")?.passed, true);
    assert.equal(byId.get("has_two_orgs")?.passed, true);
    assert.equal(byId.get("impossible_row_law")?.passed, false);
    assert.equal(byId.get("impossible_sum")?.passed, false);
    assert.equal(byId.get("non_boolean_row_expr")?.passed, false);
    assert.equal(byId.get("cross_type_comparison")?.passed, false);
    assert.equal(byId.get("vacuous_all_null")?.passed, false);

    // Reject param() inside row invariant statically
    assert.deepEqual(
      errorCodes(() =>
        compileHybridUnit({
          ...formatHybridUnit(u),
          invariants: [
            {
              id: "bad_param",
              description: "含参数",
              clock: NOV,
              scope: "row",
              expr: "hc > param(x)",
            },
          ],
        }),
      ),
      ["GRAPH_INVALID"],
    );
  });

  test("a check says which cells it left out, and never settles on one of several rows", async () => {
    const sources = fx.catalog.sources;
    const guarded = defineCatalog({
      sources: { ...sources, staff_snapshot: { ...sources.staff_snapshot!, k_anonymity: 5 } },
    });
    const table = (id: string, rest: object) => ({
      id,
      description: id,
      clock: NOV,
      scope: "table",
      ...rest,
    });
    const point = (id: string, rest: object) => ({
      id,
      description: id,
      clock: NOV,
      column: "one",
      expect: 1,
      ...rest,
    });
    const u = compileHybridUnit({
      id: "honest",
      title: "校验的诚实性",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "by_dept",
          op: "aggregate",
          from: "s",
          by: ["org_name", "department_id"],
          measures: {
            hc: {
              op: "count_distinct",
              column: "employee_id",
              title: "在职人数",
              quantity: "stock",
            },
          },
        },
        {
          id: "out",
          op: "derive",
          from: "by_dept",
          cols: {
            one: { expr: "1" },
            sparse: { expr: "CASE WHEN department_id = 'D10' THEN NULL ELSE 1 END" },
          },
        },
      ],
      assertions: [
        point("unique_row", { row_where: { department_id: "D10" } }),
        point("several_rows", { row_where: { org_name: "Org A" } }),
        point("no_row", { row_where: { department_id: "D99" } }),
      ],
      invariants: [
        table("hidden_sum", { op: "sum", column: "hc", min: 0 }),
        table("hidden_min", { op: "min", column: "hc", min: 5 }),
        table("sparse_sum", { op: "sum", column: "sparse", expect: 4 }),
        table("whole_sum", { op: "sum", column: "one", expect: 5 }),
      ],
    });
    const input = {
      instance: fx.instance,
      unit: u,
      catalog: guarded,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      manifest: fx.manifest,
    };
    const invariants = await verifyInvariants(input);
    assert.ok(invariants.ok, JSON.stringify(!invariants.ok && invariants.diagnostics));
    const [hiddenSum, hiddenMin, sparse, whole] = invariants.outcomes;
    assert.deepEqual(
      invariants.outcomes.map((o) => o.passed),
      [false, true, true, true],
      JSON.stringify(invariants.outcomes),
    );
    assert.match(hiddenSum!.detail, /1 个隐藏单元格，合计不完整/);
    assert.match(hiddenMin!.detail, /跳过 1 个隐藏单元格/);
    assert.match(sparse!.detail, /sum\(sparse\) = 4（跳过 1 个空值）/);
    assert.doesNotMatch(whole!.detail, /跳过/);

    const assertions = await verifyAssertions(input);
    assert.ok(assertions.ok, JSON.stringify(!assertions.ok && assertions.diagnostics));
    assert.deepEqual(
      assertions.outcomes.map((o) => [o.id, o.passed, o.actual]),
      [
        ["unique_row", true, 1],
        ["several_rows", false, undefined],
        ["no_row", false, undefined],
      ],
    );
    assert.match(assertions.outcomes[1]!.detail!, /命中 3 行/);
    assert.equal(assertions.outcomes[2]!.detail, undefined);
  });

  test("row-polymorphic select projects group_by cleanly across direct runs and op: call", async () => {
    const base = compileHybridUnit({
      id: "poly_select_base",
      title: "带中间列裁剪的在职与辅助指标",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "s",
          by: ["group_by"],
          measures: {
            hc_raw: { op: "count_distinct", column: "employee_id", title: "原始在职" },
            helper_rows: { op: "count", title: "内部行数" },
          },
        },
        {
          id: "calc",
          op: "derive",
          from: "agg",
          cols: { headcount: { expr: "hc_raw", title: "在职人数", quantity: "stock" } },
        },
        {
          id: "clean",
          op: "select",
          from: "calc",
          cols: ["group_by", "headcount"],
        },
      ],
      output: "clean",
    });

    assert.deepEqual(compileHybridUnit(formatHybridUnit(base)), base);
    assert.equal(
      (base.nodes.find((n) => n.id === "clean") as { pass_group_by?: true }).pass_group_by,
      true,
    );

    const caller = compileHybridUnit({
      id: "poly_select_caller",
      title: "透传并裁剪的外层单元",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        {
          id: "called",
          op: "call",
          unit_id: "poly_select_base",
          version: "1",
          group_by: "group_by",
        },
        {
          id: "doubled",
          op: "derive",
          from: "called",
          cols: { double_hc: { expr: "headcount * 2", title: "双倍人数" } },
        },
        {
          id: "out",
          op: "select",
          from: "doubled",
          cols: ["group_by", "double_hc"],
        },
      ],
      output: "out",
    });

    const staticCaller = compileHybridUnit({
      id: "poly_select_static",
      title: "静态空维度绑定调用",
      version: "1",
      status: "certified",
      space: "certified",
      params: [],
      steps: [
        {
          id: "called",
          op: "call",
          unit_id: "poly_select_base",
          version: "1",
          group_by: [],
        },
      ],
      output: "called",
    });

    const reg = new UnitRegistry();
    reg.register(base);

    // 1. Explicit group_by: only org_name + headcount exposed (helper_rows & hc_raw dropped).
    const rDefault = await executeUnit({
      group_by: ["org_name"],
      instance: fx.instance,
      unit: base,
      catalog: fx.catalog,
      registry: reg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(rDefault.ok, JSON.stringify(!rDefault.ok && rDefault.diagnostics));
    assert.deepEqual(
      rDefault.result.columns.map((c) => c.key),
      ["org_name", "headcount"],
    );

    // 2. Empty group_by: company-wide scalar row with only headcount.
    const rTotal = await executeUnit({
      instance: fx.instance,
      unit: base,
      catalog: fx.catalog,
      registry: reg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: [],
      require_aggregated: true,
    });
    assert.ok(rTotal.ok, JSON.stringify(!rTotal.ok && rTotal.diagnostics));
    assert.deepEqual(
      rTotal.result.columns.map((c) => c.key),
      ["headcount"],
    );
    assert.equal(rTotal.result.rows.length, 1);
    const totalSum = rDefault.result.rows.reduce((sum, r) => sum + Number(r.headcount!.value), 0);
    assert.equal(Number(rTotal.result.rows[0]!.headcount!.value), totalSum);

    // 3. Forwarded via op: call with custom dimension.
    const rCaller = await executeUnit({
      instance: fx.instance,
      unit: caller,
      catalog: fx.catalog,
      registry: reg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: ["job_level"],
      require_aggregated: true,
    });
    assert.ok(rCaller.ok, JSON.stringify(!rCaller.ok && rCaller.diagnostics));
    assert.deepEqual(
      rCaller.result.columns.map((c) => c.key),
      ["job_level", "double_hc"],
    );

    // 4. Static empty [] binding via op: call resolves select cleanly.
    const rStatic = await executeUnit({
      instance: fx.instance,
      unit: staticCaller,
      catalog: fx.catalog,
      registry: reg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      require_aggregated: true,
    });
    assert.ok(rStatic.ok, JSON.stringify(!rStatic.ok && rStatic.diagnostics));
    assert.deepEqual(
      rStatic.result.columns.map((c) => c.key),
      ["headcount"],
    );
    assert.equal(Number(rStatic.result.rows[0]!.headcount!.value), totalSum);

    // 5. Reject select that resolves to zero columns.
    const onlyDynamic = compileHybridUnit({
      id: "only_dyn_select",
      title: "仅动态列裁剪",
      version: "1",
      status: "draft",
      space: "personal",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "agg",
          op: "aggregate",
          from: "s",
          by: ["group_by"],
          measures: { hc: { op: "count" } },
        },
        { id: "out", op: "select", from: "agg", cols: ["group_by"] },
      ],
      output: "out",
    });
    const emptyRes = typeCheck({
      unit: onlyDynamic,
      catalog: fx.catalog,
      registry: reg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: [],
    });
    assert.equal(emptyRes.ok, false);
    assert.ok(!emptyRes.ok && emptyRes.diagnostics.some((d) => d.code === "GRAPH_INVALID"));

    const piiSelect = compileHybridUnit({
      id: "pii_select_check",
      title: "实名列裁剪拦截",
      version: "1",
      status: "draft",
      space: "personal",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "out", op: "select", from: "s", cols: ["group_by", "job_level"] },
      ],
      output: "out",
    });
    const piiBlocked = typeCheck({
      unit: piiSelect,
      catalog: fx.catalog,
      registry: reg,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      group_by: ["employee_name"],
    });
    assert.equal(piiBlocked.ok, false);
    assert.ok(!piiBlocked.ok && piiBlocked.diagnostics.some((d) => d.code === "PII_UNAUTHORIZED"));
  });

  test("ordered_values acts as a closed ordered domain in typeCheck (eq, neq, in_set, param, CASE)", () => {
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
    const checkWhere = (
      where: string,
      paramsDef: {
        name: string;
        type: "string" | "string_list";
        title: string;
        default: unknown;
      }[] = [],
      params?: Record<string, unknown>,
    ) => {
      const unit = compileHybridUnit({
        id: "domain_check",
        title: "封闭域校验",
        version: "1",
        status: "draft",
        space: "personal",
        params: paramsDef,
        steps: [
          { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
          { id: "f", op: "filter", from: "s", where },
          {
            id: "a",
            op: "aggregate",
            from: "f",
            by: ["org_name"],
            measures: { hc: { op: "count" } },
          },
        ],
        output: "a",
      });
      return typeCheck({
        unit,
        catalog: orderedCatalog,
        registry: new UnitRegistry(),
        viewer: VIEWERS.all,
        clock: NOV,
        manifest: fx.manifest,
        params,
      });
    };

    // Valid closed-domain equality, inequality, IN set, contains substring, NULL check, and open string column pass.
    assert.equal(checkWhere("job_level = 'P7'").ok, true);
    assert.equal(checkWhere("job_level != 'P5'").ok, true);
    assert.equal(checkWhere("job_level IN ('P6', 'P7')").ok, true);
    assert.equal(checkWhere("contains(job_level, 'P')").ok, true);
    assert.equal(checkWhere("job_level IS NOT NULL").ok, true);
    assert.equal(checkWhere("org_name = '任意组织名'").ok, true);

    // Invalid literal in eq, reversed eq, neq, in_set, and CASE WHEN are rejected with DOMAIN_VIOLATION.
    for (const bad of [
      "job_level = 'P9'",
      "'P9' = job_level",
      "job_level != '不存在职级'",
      "job_level IN ('P6', 'P9')",
      "CASE WHEN job_level = 'M9' THEN 1 ELSE 0 END = 1",
    ]) {
      const res = checkWhere(bad);
      assert.equal(res.ok, false, `expected DOMAIN_VIOLATION for ${bad}`);
      assert.ok(
        !res.ok && res.diagnostics.some((d) => d.code === "DOMAIN_VIOLATION"),
        `expected DOMAIN_VIOLATION for ${bad}, got ${JSON.stringify(!res.ok && res.diagnostics)}`,
      );
      if (!res.ok) {
        const diag = res.diagnostics.find((d) => d.code === "DOMAIN_VIOLATION")!;
        assert.equal(diag.disposition, "retry_with_fix");
        assert.ok(diag.suggestion.includes("P7"));
      }
    }

    // Resolved string and string_list params (both explicit and default) are checked against the closed domain too.
    const badDefaultParam = checkWhere("job_level = param(lv)", [
      { name: "lv", type: "string", title: "职级", default: "P9" },
    ]);
    assert.equal(badDefaultParam.ok, false);
    assert.ok(
      !badDefaultParam.ok && badDefaultParam.diagnostics.some((d) => d.code === "DOMAIN_VIOLATION"),
    );

    const badParam = checkWhere(
      "job_level = param(lv)",
      [{ name: "lv", type: "string", title: "职级", default: "P6" }],
      { lv: "P9" },
    );
    assert.equal(badParam.ok, false);
    assert.ok(!badParam.ok && badParam.diagnostics.some((d) => d.code === "DOMAIN_VIOLATION"));

    const badListParam = checkWhere(
      "job_level IN (param(lvs))",
      [{ name: "lvs", type: "string_list", title: "职级列表", default: ["P6"] }],
      { lvs: ["P6", "M9"] },
    );
    assert.equal(badListParam.ok, false);
    assert.ok(
      !badListParam.ok && badListParam.diagnostics.some((d) => d.code === "DOMAIN_VIOLATION"),
    );

    const okListParam = checkWhere(
      "job_level IN (param(lvs))",
      [{ name: "lvs", type: "string_list", title: "职级列表", default: ["P6"] }],
      { lvs: ["P6", "P7"] },
    );
    assert.equal(okListParam.ok, true);

    // Passing explicit `{ lv: undefined }` falls back to default and MUST NOT bypass DOMAIN_VIOLATION.
    const undefOverride = checkWhere(
      "job_level = param(lv)",
      [{ name: "lv", type: "string", title: "职级", default: "P9" }],
      { lv: undefined },
    );
    assert.equal(undefOverride.ok, false);
    assert.ok(
      !undefOverride.ok && undefOverride.diagnostics.some((d) => d.code === "DOMAIN_VIOLATION"),
    );

    const dimInExpr = compileHybridUnit({
      id: "dim_in_expr",
      title: "未声明的业务参数",
      version: "1",
      status: "draft",
      space: "personal",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "job_level = param(missing)" },
        {
          id: "a",
          op: "aggregate",
          from: "f",
          by: ["org_name"],
          measures: { hc: { op: "count" } },
        },
      ],
      output: "a",
    });
    const dimRes = typeCheck({
      unit: dimInExpr,
      catalog: orderedCatalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(dimRes.ok, false);
    if (!dimRes.ok) {
      assert.ok(dimRes.diagnostics.some((d) => d.code === "REFERENCE_UNKNOWN"));
      assert.ok(!dimRes.diagnostics.some((d) => d.code === "DOMAIN_VIOLATION"));
    }

    // Unauthorized viewers probing an ordered_values column outside their grant must NEVER receive its title or enum list.
    const orderedPerfCatalog = defineCatalog({
      sources: {
        ...orderedCatalog.sources,
        staff_snapshot: {
          ...orderedCatalog.sources.staff_snapshot!,
          columns: {
            ...orderedCatalog.sources.staff_snapshot!.columns,
            perf_rating: {
              ...orderedCatalog.sources.staff_snapshot!.columns.perf_rating!,
              title: "机密绩效评级",
              ordered_values: ["S", "A", "B", "C"],
            },
          },
        },
      },
    });
    const probe = compileHybridUnit({
      id: "probe_unauthorized_domain",
      title: "探测受限列词表",
      version: "1",
      status: "draft",
      space: "personal",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "perf_rating = 'probe'" },
        {
          id: "a",
          op: "aggregate",
          from: "f",
          by: ["org_name"],
          measures: { hc: { op: "count" } },
        },
      ],
      output: "a",
    });
    const probeRes = typeCheck({
      unit: probe,
      catalog: orderedPerfCatalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.noPerf,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(probeRes.ok, false);
    if (!probeRes.ok) {
      assert.ok(probeRes.diagnostics.some((d) => d.code === "ACCESS_UNAUTHORIZED"));
      assert.ok(!probeRes.diagnostics.some((d) => d.code === "DOMAIN_VIOLATION"));
      assert.ok(!JSON.stringify(probeRes.diagnostics).includes("机密绩效评级"));
    }

    // No-op rename `{ column: "org_name", as: "org_name" }` alongside group_by deduplicates cleanly.
    const noopAlias = compileHybridUnit({
      id: "noop_alias_select",
      title: "同名重命名去重",
      version: "1",
      status: "draft",
      space: "personal",
      params: [],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["group_by"],
          measures: { hc: { op: "count" } },
        },
        {
          id: "out",
          op: "select",
          from: "a",
          cols: ["group_by", { column: "org_name", as: "org_name", title: "组织" }, "hc"],
        },
      ],
      output: "out",
    });
    const noopRes = typeCheck({
      group_by: ["org_name"],
      unit: noopAlias,
      catalog: orderedCatalog,
      registry: new UnitRegistry(),
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
    assert.equal(noopRes.ok, true);
  });
});

test("group_by is reserved for the query axis in catalog and recipe names", () => {
  const staff = fx.catalog.sources.staff_snapshot!;
  assert.throws(
    () =>
      defineCatalog({
        sources: {
          staff_snapshot: {
            ...staff,
            columns: { ...staff.columns, group_by: staff.columns.org_name },
          },
        },
      }),
    /group_by/,
  );
  const scan = { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" };
  const recipe = {
    id: "size",
    title: "人数",
    steps: [
      scan,
      {
        id: "result",
        op: "aggregate",
        from: "raw",
        by: ["group_by"],
        measures: { n: { op: "count" } },
      },
    ],
  };
  for (const invalid of [
    { params: [{ name: "group_by", type: "string", title: "列名" }] },
    { params: [{ name: "dims", type: "dimensions", title: "分组" }] },
    { steps: [scan, { ...recipe.steps[1], by: ["param(group_by)"] }] },
    { steps: [scan, { ...recipe.steps[1], measures: { group_by: { op: "count" } } }] },
    { steps: [scan, { id: "out", op: "derive", from: "raw", cols: { group_by: "1" } }] },
    { steps: [{ id: "out", op: "call", unit_id: "size", args: { dims: ["org_name"] } }] },
  ])
    assert.throws(() => compileHybridUnit({ ...recipe, ...invalid }), KernelError);
  const unit = compileHybridUnit(recipe);
  assert.deepEqual(unit.params, []);
  assert.ok(!("params" in formatHybridUnit(unit)));
});

test("a fixed metric rejects forwarded and extra axes even through a nested call", () => {
  const registry = new UnitRegistry();
  const fixed = registry.register(
    compileHybridUnit({
      id: "fixed_size",
      title: "组织人数",
      output: "result",
      steps: [
        { id: "raw", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "result",
          op: "aggregate",
          from: "raw",
          by: ["org_name"],
          measures: { n: { op: "count" } },
        },
        {
          id: "unused",
          op: "aggregate",
          from: "raw",
          by: ["group_by"],
          measures: { n: { op: "count" } },
        },
      ],
    }),
  );
  const call = (unit_id: string, group_by?: string | string[]) =>
    compileHybridUnit({
      id: `wrapper_${unit_id}`,
      title: "人数",
      steps: [{ id: "read", op: "call", unit_id, group_by }],
    });
  const check = (unit: typeof fixed) =>
    typeCheck({
      unit,
      registry,
      catalog: fx.catalog,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
    });
  const invalid = registry.register(call(fixed.id, "group_by"));
  for (const unit of [invalid, call(fixed.id, ["job_level"]), call(invalid.id)]) {
    const result = check(unit);
    assert.ok(!result.ok && result.diagnostics.some((d) => d.message.includes("不支持动态分组")));
  }
  for (const keys of [undefined, [], ["org_name"]]) {
    const unit = call(fixed.id, keys);
    assert.ok(check(unit).ok);
    assert.ok(!("args" in formatHybridUnit(unit).steps[0]!));
  }
});
