import assert from "node:assert/strict";
import { test } from "node:test";
import { defineCatalog, type Catalog } from "../src/engine/catalog.ts";
import { analysisControls } from "../src/engine/controls.ts";
import { logicDigest, unitIdentity } from "../src/engine/digest.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import { checkDefinition } from "../src/engine/type_checker.ts";
import { CardHostContextSchema, KernelOrgDirectoryViewSchema } from "../src/protocol.ts";
import { KernelError } from "../src/protocol/types.ts";
import { checkDemo, demo, demoSources } from "./demo.ts";

function baseRawCatalog() {
  return {
    sources: {
      staff: {
        id: "staff",
        title: "员工快照",
        role: "entity_state",
        table_ref: "staff.parquet",
        privacy_tier: "governed_business",
        entity: "employee",
        time_column: "period_month",
        time_grain: "month",
        org_scope: { org_column: "org_name", context_label: "在职组织" },
        columns: {
          period_month: { scalar: "date", title: "月份" },
          employee_id: {
            scalar: "string",
            title: "员工",
            identity: { entity: "employee", class: "entity_key", person_entity: true },
          },
          org_name: { scalar: "string", title: "事业部" },
          dept_set: { scalar: "string", title: "部门集" },
          dept_name: { scalar: "string", title: "部门" },
          job_family: { scalar: "string", title: "职族" },
          job_title: { scalar: "string", title: "职位" },
        },
      },
    },
  };
}

test("defineCatalog accepts valid org_directory and hierarchies and rejects invalid declarations", () => {
  const valid = defineCatalog({
    ...baseRawCatalog(),
    org_directory: { table_ref: "org_units.parquet", logical_table_ref: "org_units.parquet" },
    hierarchies: {
      org: {
        title: "组织架构",
        levels: ["org_name", "dept_set", "dept_name"],
        level_tiers: { org_name: "organization", dept_set: "dept_set", dept_name: "department" },
      },
      job: {
        title: "职务体系",
        levels: ["job_family", "job_title"],
      },
    },
  });
  assert.equal(valid.org_directory?.table_ref, "org_units.parquet");
  assert.deepEqual(valid.hierarchies?.org?.levels, ["org_name", "dept_set", "dept_name"]);

  const tableRefValid = defineCatalog({
    ...baseRawCatalog(),
    org_directory: { table_ref: "analytics.org_units" },
  });
  assert.equal(tableRefValid.org_directory?.table_ref, "analytics.org_units");

  const invalidCases: [string, unknown, RegExp][] = [
    [
      "bad org_directory table_ref",
      { ...baseRawCatalog(), org_directory: { table_ref: "not a valid ref!" } },
      /table_ref/,
    ],
    [
      "invalid hierarchy key",
      {
        ...baseRawCatalog(),
        hierarchies: { BadKey: { title: "非法键", levels: ["org_name", "dept_name"] } },
      },
      /BadKey|hierarchies/,
    ],
    [
      "fewer than 2 levels",
      {
        ...baseRawCatalog(),
        hierarchies: { org: { title: "单层", levels: ["org_name"] } },
      },
      /至少需要 2 个列/,
    ],
    [
      "duplicate levels",
      {
        ...baseRawCatalog(),
        hierarchies: { org: { title: "重复层", levels: ["org_name", "org_name"] } },
      },
      /不能重复/,
    ],
    [
      "unknown column in levels",
      {
        ...baseRawCatalog(),
        hierarchies: { org: { title: "未知列", levels: ["org_name", "missing_col"] } },
      },
      /未知列「missing_col」/,
    ],
    [
      "level_tiers key outside levels",
      {
        ...baseRawCatalog(),
        hierarchies: {
          org: {
            title: "映射越界",
            levels: ["org_name", "dept_name"],
            level_tiers: { job_family: "family" },
          },
        },
      },
      /不属于 levels/,
    ],
    [
      "empty level_tiers value",
      {
        ...baseRawCatalog(),
        hierarchies: {
          org: {
            title: "空标签",
            levels: ["org_name", "dept_name"],
            level_tiers: { org_name: "   " },
          },
        },
      },
      /不能为空字符串/,
    ],
  ];

  for (const [label, doc, pattern] of invalidCases) {
    assert.throws(
      () => defineCatalog(doc),
      (err: unknown) =>
        err instanceof KernelError &&
        err.diagnostics.some((d) => d.code === "CATALOG_INVALID" && pattern.test(d.message)),
      label,
    );
  }
});

test("org_directory and hierarchies never alter metric logicDigest or unitIdentity", () => {
  const unit = demo.registry.resolve("ytd_voluntary_turnover_rate")!;
  const bareCatalog: Catalog = { sources: demo.catalog.sources };
  const decoratedCatalog: Catalog = {
    sources: demo.catalog.sources,
    org_directory: {
      table_ref: "custom_org_units.parquet",
      logical_table_ref: "custom_org_units.parquet",
    },
    hierarchies: {
      org: {
        title: "变更后的组织架构",
        levels: ["organization_name", "department_name"],
        level_tiers: { organization_name: "bu", department_name: "dept" },
      },
      job: {
        title: "职务与职级",
        levels: ["job_family_name", "job_title", "job_level_band"],
      },
    },
  };

  assert.equal(
    logicDigest(unit, demo.registry, bareCatalog),
    logicDigest(unit, demo.registry, demo.catalog),
  );
  assert.equal(
    logicDigest(unit, demo.registry, bareCatalog),
    logicDigest(unit, demo.registry, decoratedCatalog),
  );

  const checkedBare = checkDefinition({ ...demo, catalog: bareCatalog, unit });
  const checkedDecorated = checkDefinition({ ...demo, catalog: decoratedCatalog, unit });
  assert.equal(checkedBare.ok, true);
  assert.equal(checkedDecorated.ok, true);
  if (checkedBare.ok && checkedDecorated.ok) {
    assert.deepEqual(unitIdentity(checkedBare.checked), unitIdentity(checkedDecorated.checked));
  }
});

test("analysisControls trims catalog hierarchies to groupable query dimensions and omits empty hierarchies", () => {
  const hcUnit = demo.registry.resolve("active_headcount")!;
  const hcChecked = checkDemo(hcUnit);

  // Without catalogHierarchies, hierarchies field is omitted completely.
  const withoutHierarchies = analysisControls([hcChecked], demoSources, hcChecked.output_columns);
  assert.equal("hierarchies" in withoutHierarchies, false);

  // With catalogHierarchies, keeps multi-level groupable hierarchies and trims unavailable columns.
  const withHierarchies = analysisControls([hcChecked], demoSources, hcChecked.output_columns, {
    org: {
      title: "组织架构",
      levels: ["legal_entity_name", "organization_name", "department_name"],
      level_tiers: {
        legal_entity_name: "legal_entity",
        organization_name: "organization",
        department_name: "department",
      },
    },
    job: {
      title: "职务体系",
      levels: ["job_family_name", "job_title"],
    },
    single_after_trim: {
      title: "裁剪后仅剩一层",
      levels: ["organization_name", "department_id"],
    },
  });
  assert.deepEqual(withHierarchies.hierarchies, [
    {
      id: "org",
      title: "组织架构",
      levels: ["legal_entity_name", "organization_name", "department_name"],
      level_tiers: {
        legal_entity_name: "legal_entity",
        organization_name: "organization",
        department_name: "department",
      },
    },
    {
      id: "job",
      title: "职务体系",
      levels: ["job_family_name", "job_title"],
    },
  ]);

  // On strict-anonymous Q12 survey, job_title is not a safe slice, so `job` drops out and
  // `legal_entity_name` is trimmed out of `org` along with its level_tiers entry.
  const q12Unit = demo.registry.resolve("q12_q01_favorability")!;
  const q12Checked = checkDemo(q12Unit);
  const q12Controls = analysisControls([q12Checked], demoSources, q12Checked.output_columns, {
    org: {
      title: "组织架构",
      levels: ["legal_entity_name", "organization_name", "department_name"],
      level_tiers: {
        legal_entity_name: "legal_entity",
        organization_name: "organization",
        department_name: "department",
      },
    },
    job: {
      title: "职务体系",
      levels: ["job_family_name", "job_title"],
    },
  });
  assert.deepEqual(q12Controls.hierarchies, [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "department_name"],
      level_tiers: { organization_name: "organization", department_name: "department" },
      trimmed_coarser: true,
    },
  ]);

  // Cross-fact combination trims legacy `org_hierarchy` to the common groupable dimensions too.
  const narrowedDemoSources = demoSources.map((s) =>
    s.id === "q12_survey"
      ? {
          ...s,
          org_hierarchy: ["organization_name"],
          safe_slice_dimensions: s.safe_slice_dimensions?.filter((d) => d !== "department_name"),
        }
      : s,
  );
  const crossFactControls = analysisControls(
    [hcChecked, q12Checked],
    narrowedDemoSources,
    [...hcChecked.output_columns, ...q12Checked.output_columns],
    {
      org: {
        title: "组织架构",
        levels: ["organization_name", "department_name"],
      },
    },
  );
  assert.deepEqual(crossFactControls.org_hierarchy, ["organization_name"]);
  assert.equal("hierarchies" in crossFactControls, false);

  const q12Invited = demo.registry.resolve("q12_invited")!;
  const q12InvitedChecked = checkDemo(q12Invited);
  const crossSurveyControls = analysisControls(
    [q12InvitedChecked, q12Checked],
    narrowedDemoSources,
    [...q12InvitedChecked.output_columns, ...q12Checked.output_columns],
    {
      org: {
        title: "组织架构",
        levels: ["organization_name", "department_name"],
      },
    },
  );
  assert.deepEqual(crossSurveyControls.org_hierarchy, ["organization_name"]);
  assert.equal("hierarchies" in crossSurveyControls, false);

  // When a unit fixes grouping (no groupable dimensions), hierarchies is omitted.
  const fixedUnit = compileHybridUnit({
    id: "fixed_hc",
    title: "固定分组人数",
    steps: [
      { id: "raw", op: "scan", source: "employee_snapshot", time: "at(clock)" },
      {
        id: "agg",
        op: "aggregate",
        from: "raw",
        by: ["organization_name"],
        measures: { n: { op: "count_distinct", column: "employee_id", title: "人数" } },
      },
    ],
  });
  const fixedChecked = checkDemo(fixedUnit);
  const fixedControls = analysisControls(
    [fixedChecked],
    demoSources,
    fixedChecked.output_columns,
    demo.catalog.hierarchies,
  );
  assert.equal("hierarchies" in fixedControls, false);

  // Protocol schemas accept the extended org directory and card host context fields.
  const parsedDir = KernelOrgDirectoryViewSchema.parse({
    organizations: ["产品与技术事业部"],
    departments: [
      {
        department_id: "technology",
        department_name: "产品与技术事业部",
        department_id_path: "/technology/",
        organization: "产品与技术事业部",
        parent_id: null,
        tier_key: "organization",
        tier_label: "事业部",
        represents_org: "产品与技术事业部",
      },
    ],
  });
  const parsedHost = CardHostContextSchema.parse({
    ...withHierarchies,
    org_directory: parsedDir,
    available_metrics: [],
  });
  assert.equal(parsedHost.hierarchies?.length, 2);
});
