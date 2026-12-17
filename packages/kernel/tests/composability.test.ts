import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import {
  buildWorkspaceInstructions,
  compileHybridUnit,
  defineCatalog,
  diffUnits,
  executeUnit,
  extractPolicy,
  fork,
  formatHybridUnit,
  KernelError,
  logicDigest,
  parsePolicy,
  typeCheck,
  UnitRegistry,
  verifyInvariants,
  type ClockSpec,
  type GovernancePolicy,
} from "../src/index.ts";
import { buildFixture, plain, VIEWERS } from "./fixture.ts";

const fx = await buildFixture();
after(() => fx.cleanup());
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
          measures: { n: { op: "count_distinct", column: "employee_id" } },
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
  test("propagates to OutputColumn, sorts SQL output in declared business order, and surfaces in instructions", async () => {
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
          measures: { hc: { op: "count_distinct", column: "employee_id" } },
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

    const instructions = buildWorkspaceInstructions({
      catalog: orderedCatalog,
      certified_units: [],
      viewer: VIEWERS.all,
      watermarks: fx.manifest.watermarks,
    });
    assert.ok(instructions.includes("可选值：P7 / P5 / P6 / P8 / P4"));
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
    // `ColumnSpecSchema` itself rejects ordered_values on non-string columns in unused column_sets and plugins.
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
    assert.deepEqual(
      errorCodes(() =>
        compileHybridUnit({
          id: "plugin_ordered_num",
          title: "插件非法有序值",
          version: "1",
          status: "draft",
          space: "personal",
          params: [],
          steps: [
            { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
            { id: "a", op: "aggregate", from: "s", by: [], measures: { n: { op: "count" } } },
            {
              id: "p",
              op: "transform_plugin",
              from: "a",
              plugin_id: "x",
              output_schema: { n: { scalar: "number", title: "数值", ordered_values: ["a"] } },
            },
          ],
        }),
      ),
      ["GRAPH_INVALID"],
    );
  });
});

describe("dimensions parameter polymorphism & call composition", () => {
  function buildComposableUnits() {
    const registry = new UnitRegistry();
    const headcount = compileHybridUnit({
      id: "hc_poly",
      title: "在职人数（可变粒度）",
      version: "1",
      status: "certified",
      space: "certified",
      params: [{ name: "group_by", type: "dimensions", title: "分组维度", default: ["org_name"] }],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        {
          id: "a",
          op: "aggregate",
          from: "s",
          by: ["param(group_by)"],
          measures: {
            hc: { op: "count_distinct", column: "employee_id", quantity: "stock" },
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
      params: [{ name: "group_by", type: "dimensions", title: "分组维度", default: ["org_name"] }],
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
          by: ["param(group_by)"],
          measures: {
            leavers: { op: "count_distinct", column: "employee_id", quantity: "flow" },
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
      params: [{ name: "group_by", type: "dimensions", title: "分组维度", default: ["org_name"] }],
      steps: [
        {
          id: "h",
          op: "call",
          unit_id: "hc_poly",
          version: "1",
          args: { group_by: "param(group_by)" },
        },
        {
          id: "l",
          op: "call",
          unit_id: "leaves_poly",
          version: "1",
          args: { group_by: "param(group_by)" },
        },
        {
          id: "j",
          op: "left_join",
          left: "h",
          right: "l",
          on: ["param(group_by)"],
          org_attribution: "left",
        },
        {
          id: "r",
          op: "derive",
          from: "j",
          cols: {
            leave_ratio: { expr: "coalesce(leavers, 0) / hc", quantity: "rate" },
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
          args: { group_by: [] },
        },
      ],
    });
    registry.register(headcount);
    registry.register(leaves);
    registry.register(ratio);
    registry.register(companySummary);
    return { registry, headcount, leaves, ratio, companySummary };
  }

  test("serves company-wide ([]), by-org, multi-level call forwarding, static call binding, hybrid round-trip and fork", async () => {
    const { registry, ratio, companySummary } = buildComposableUnits();

    // Hybrid round-trip stays exact.
    assert.deepEqual(compileHybridUnit(formatHybridUnit(ratio)), ratio);
    assert.deepEqual(compileHybridUnit(formatHybridUnit(companySummary)), companySummary);

    // Default (by org_name)
    const byOrg = await executeUnit({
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

    // Empty dimensions ([]) -> 1 scalar company-wide row, reconciling with org sum!
    const overall = await executeUnit({
      instance: fx.instance,
      unit: ratio,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      params: { group_by: [] },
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

    // Fork with set_group_by clears group_by_param and diffUnits records the group_by change.
    const forked = fork(
      "hc_poly",
      [{ kind: "set_group_by", node: "a", group_by: ["job_level"] }],
      registry,
      { id: "hc_by_level_fork", title: "按职级派生" },
    );
    const diff = diffUnits(registry.resolve("hc_poly")!, forked, registry);
    assert.ok(diff.entries.some((e) => e.category === "group_by"));
  });

  test("enforces every governance axiom on columns injected via dimensions parameter", async () => {
    const { registry, headcount } = buildComposableUnits();

    // 1. Withheld PII column injected via group_by -> PII_UNAUTHORIZED
    const pii = typeCheck({
      unit: headcount,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      params: { group_by: ["employee_name"] },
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
      params: { group_by: ["employee_id"] },
      require_aggregated: true,
    });
    assert.equal(entityKey.ok, false);
    assert.ok(
      entityKey.diagnostics.some(
        (d) =>
          d.code === "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN" || d.code === "IDENTITY_LEAK_FORBIDDEN",
      ),
    );

    // 3. Unauthorized sensitivity column injected via group_by -> SENSITIVITY_UNAUTHORIZED
    const sens = typeCheck({
      unit: headcount,
      catalog: fx.catalog,
      registry,
      viewer: VIEWERS.all,
      clock: NOV,
      manifest: fx.manifest,
      params: { group_by: ["perf_rating"] },
      require_aggregated: true,
    });
    assert.equal(sens.ok, false);
    assert.ok(sens.diagnostics.some((d) => d.code === "SENSITIVITY_UNAUTHORIZED"));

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
      params: { group_by: ["job_level"] },
      require_aggregated: true,
    });
    assert.ok(kChecked.ok);
    assert.equal(kChecked.checked.suppression.gates[0]?.having_min_support, true);

    // 5. Strict anonymous survey rejects non-slice dimension injected via dimensions param!
    const surveyPoly = compileHybridUnit({
      id: "survey_poly",
      title: "问卷可变切片",
      version: "1",
      status: "certified",
      space: "certified",
      params: [{ name: "group_by", type: "dimensions", title: "切片", default: ["org_name"] }],
      steps: [
        {
          id: "s",
          op: "survey_summarize",
          source: "enps_survey",
          time: "latest_on_or_before(clock)",
          by: ["param(group_by)"],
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
      params: { group_by: ["tenure_band"] },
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
        params: { group_by: bad },
        require_aggregated: true,
      });
      assert.equal(res.ok, false, JSON.stringify(bad));
      assert.ok(res.diagnostics.some((d) => d.code === "PARAM_INVALID"));
    }

    // 7. dimensions param used in a row expression is rejected with TYPE_MISMATCH
    const badExprUnit = compileHybridUnit({
      id: "bad_dim_in_filter",
      title: "非法使用维度参数",
      version: "1",
      status: "draft",
      space: "personal",
      params: [{ name: "dims", type: "dimensions", title: "维度", default: ["org_name"] }],
      steps: [
        { id: "s", op: "scan", source: "staff_snapshot", time: "at(clock)" },
        { id: "f", op: "filter", from: "s", where: "org_name = param(dims)" },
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
    assert.ok(badExpr.diagnostics.some((d) => d.code === "TYPE_MISMATCH"));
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
          measures: { hc: { op: "count_distinct", column: "employee_id", quantity: "stock" } },
        },
        {
          id: "tot",
          op: "aggregate",
          from: "s",
          by: [],
          measures: { total: { op: "count_distinct", column: "employee_id", quantity: "stock" } },
        },
        { id: "j", op: "left_join", left: "by_org", right: "tot", on: [] },
        {
          id: "out",
          op: "derive",
          from: "j",
          cols: { share: { expr: "hc / total", quantity: "rate" } },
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
});
