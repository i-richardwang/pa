import assert from "node:assert/strict";
import { test } from "node:test";
import { analysisControls } from "../src/engine/controls.ts";
import { compileHybridUnit } from "../src/engine/hybrid.ts";
import type { AnalysisViewer } from "../src/engine/types.ts";
import { typeCheck } from "../src/engine/type_checker.ts";
import type { CardSourceMeta } from "../src/protocol/card.ts";
import { KernelError } from "../src/protocol/types.ts";
import { checkDemo, demo, demoSources } from "./demo.ts";

function controlsForUnit(unitId: string, sources: readonly CardSourceMeta[] = demoSources) {
  const unit = demo.registry.resolve(unitId);
  assert.ok(unit, `missing demo unit ${unitId}`);
  const checked = checkDemo(unit);
  return analysisControls([checked], sources, checked.output_columns);
}

test("observesOutcome 次要流不抹掉左侧统计对象维度：离职系列支持 leave_type 筛选与分组，排除右侧 fte 与时间列", () => {
  for (const unitId of ["ytd_leavers", "ytd_voluntary_leavers", "ytd_involuntary_leavers"]) {
    const ctx = controlsForUnit(unitId);
    const byKey = new Map(ctx.dimensions.map((d) => [d.key, d]));
    assert.equal(byKey.get("leave_type")?.groupable, true, `${unitId} should group by leave_type`);
    assert.equal(
      byKey.has("fte"),
      false,
      `${unitId} must not expose fte from semi_join right side`,
    );
    assert.equal(byKey.has("record_date"), false, `${unitId} must exclude own time_column`);
    assert.equal(byKey.has("employee_id"), false, `${unitId} must exclude identity key`);
    assert.equal(byKey.has("employee_name"), false, `${unitId} must exclude PII column`);
    assert.equal(byKey.has("department_id"), false, `${unitId} must exclude hidden column`);
    assert.equal(byKey.get("period_month")?.groupable, true, `${unitId} period_month is groupable`);
    assert.equal(ctx.membership_only, false);
    assert.deepEqual(ctx.org_hierarchy, ["organization_name", "department_name"]);
  }
});

test("组织范围覆盖全部扫描来源，包含半连接依赖，排除无组织约束的全局存续流", () => {
  const scopes = controlsForUnit("ytd_leavers").org_sources;
  assert.deepEqual(scopes?.map((s) => s.id).sort(), ["employee_snapshot", "leave_events"]);
  assert.ok(scopes?.every((s) => s.level === "department"));
  const retained = controlsForUnit("hire_cohort_retention").org_sources;
  assert.deepEqual(retained?.map((s) => s.id).sort(), ["employee_snapshot", "hire_events"]);
});

test("hire_cohort_retention 保留入职流可用日期列 period_month 分组和筛选，排除自身时间列 record_date", () => {
  const ctx = controlsForUnit("hire_cohort_retention");
  const byKey = new Map(ctx.dimensions.map((d) => [d.key, d]));
  assert.equal(byKey.get("period_month")?.scalar, "date");
  assert.equal(byKey.get("period_month")?.groupable, true);
  assert.equal(byKey.has("record_date"), false);
  assert.equal(byKey.get("organization_name")?.groupable, true);
  assert.equal(byKey.has("fte"), false);
});

test("ytd_avg_headcount 保持多阶段动态传递，ytd_turnover_rate 排除单侧字段", () => {
  const avg = controlsForUnit("ytd_avg_headcount");
  const avgKeys = new Map(avg.dimensions.map((d) => [d.key, d]));
  assert.equal(avgKeys.get("organization_name")?.groupable, true);
  assert.equal(avgKeys.get("job_level_band")?.groupable, true);
  assert.equal(avgKeys.get("fte")?.groupable, true);
  assert.equal(avgKeys.has("period_month"), false);

  for (const unitId of [
    "ytd_total_turnover_rate",
    "ytd_voluntary_turnover_rate",
    "ytd_involuntary_turnover_rate",
  ]) {
    const rate = controlsForUnit(unitId);
    const rateKeys = new Map(rate.dimensions.map((d) => [d.key, d]));
    assert.equal(rateKeys.has("leave_type"), false, `${unitId} excludes leave_type`);
    assert.equal(rateKeys.has("fte"), false, `${unitId} excludes fte`);
    assert.equal(rateKeys.get("organization_name")?.groupable, true);
    assert.equal(rateKeys.get("job_level_band")?.groupable, true);
  }
});

test("headcount_plan_utilization 排除输出中的隐藏列 department_id；headcount_share 保持可分组", () => {
  const util = controlsForUnit("headcount_plan_utilization");
  const utilKeys = new Map(util.dimensions.map((d) => [d.key, d]));
  assert.equal(utilKeys.has("department_id"), false);
  assert.equal(utilKeys.has("planned_headcount"), false);
  assert.equal(utilKeys.get("organization_name")?.groupable, true);
  assert.equal(utilKeys.get("department_name")?.groupable, true);
  assert.equal(utilKeys.get("legal_entity_name")?.groupable, true);

  const share = controlsForUnit("headcount_share");
  const shareKeys = new Map(share.dimensions.map((d) => [d.key, d]));
  assert.equal(shareKeys.get("job_level_band")?.groupable, true);
  assert.equal(shareKeys.get("organization_name")?.groupable, true);
});

test("强匿名问卷仅保留 safe_slice_dimensions 且 membership_only 为 true", () => {
  for (const unitId of ["q12_q01_favorability", "q12_survey_participation_rate"]) {
    const ctx = controlsForUnit(unitId);
    assert.equal(ctx.membership_only, true);
    assert.deepEqual(ctx.dimensions.map((d) => d.key).toSorted(), [
      "department_name",
      "job_family_name",
      "job_level_band",
      "organization_name",
      "tenure_band",
    ]);
    assert.ok(ctx.dimensions.every((d) => d.groupable));
  }
});

test("数据源授权 fail-closed：缺任一非存续流源则返回空；缺少存续流源不影响控制项", () => {
  const withoutSnap = demoSources.filter((s) => s.id !== "employee_snapshot");
  assert.deepEqual(controlsForUnit("hire_cohort_retention", withoutSnap), {
    dimensions: [],
    org_hierarchy: [],
    membership_only: false,
  });

  const withoutLeave = demoSources.filter((s) => s.id !== "leave_events");
  assert.deepEqual(controlsForUnit("ytd_leavers", withoutLeave), {
    dimensions: [],
    org_hierarchy: [],
    membership_only: false,
  });

  const withoutSurvival = demoSources.filter((s) => s.id !== "employment_survival");
  const retention = controlsForUnit("hire_cohort_retention", withoutSurvival);
  assert.ok(retention.dimensions.some((d) => d.key === "organization_name" && d.groupable));
});

const group = "group_by";
const org = "organization_name";
const dept = "department_name";
const scan = { id: "raw", op: "scan", source: "employee_snapshot", time: "at(clock)" };
const project = { id: "kept", op: "select", from: "raw", cols: ["employee_id", org] };
const count = (id: string, from: string, by: string[], measure = "hc") => ({
  id,
  op: "aggregate",
  from,
  by,
  measures: { [measure]: { op: "count_distinct", column: "employee_id", title: "人数" } },
});
const active = count("active", "raw", [group]);
const sum = (by: string[]) => ({
  id: "total",
  op: "aggregate",
  from: "active",
  by,
  measures: { people: { op: "sum", column: "hc", title: "总人数" } },
});

function choices(
  steps: unknown[],
  groups: string[] | null = [],
  viewer: AnalysisViewer = demo.viewer,
) {
  const unit = compileHybridUnit({
    id: "group_choices",
    title: "人数",
    steps,
  });
  const result = typeCheck({ ...demo, unit, viewer, group_by: groups ?? [] });
  if (!result.ok) throw new KernelError(result.diagnostics);
  const { checked } = result;
  const { dimensions } = analysisControls([checked], demoSources, checked.output_columns);
  return new Map(dimensions.map((d) => [d.key, d.groupable]));
}

test("筛选可在投影前生效，追加分组必须能传到输出", () => {
  const before = choices([scan, project, count("active", "kept", [group])], [org]);
  assert.equal(before.get(org), true);
  assert.equal(before.get(dept), false);
  const after = choices(
    [scan, active, { id: "out", op: "select", from: "active", cols: ["hc"] }],
    [org],
  );
  assert.equal(after.get(org), false);
  assert.equal(after.get(dept), false);
  const renamed = choices(
    [
      scan,
      count("active", "raw", [group, "gender"]),
      { id: "out", op: "select", from: "active", cols: [group, "gender as work_location", "hc"] },
    ],
    [org],
  );
  assert.equal(renamed.get(org), true);
  assert.equal(renamed.get(dept), true);
  assert.equal(renamed.get("gender"), false);
  assert.equal(renamed.has("work_location"), false);
});

test("上层汇总决定保留哪些分组，中间计算用过的字段还可以追加", () => {
  const first = count("active", "raw", [group, org]);
  const closed = choices([scan, first, sum([org])], [org]);
  assert.equal(closed.get(dept), false);
  assert.equal(closed.get(org), false);
  const open = choices([scan, first, sum([group])]);
  assert.equal(open.get(org), true);
  assert.equal(open.get(dept), true);
  const fixed = choices([scan, count("active", "raw", [org])], null);
  assert.equal(fixed.has(org), true);
  assert.ok([...fixed.values()].every((v) => !v));
});

test("关联和合并只保留两侧均可按要求输出的分组", () => {
  const join = {
    id: "joined",
    op: "left_join",
    left: "active",
    right: "other",
    on: [group],
    org_attribution: "left",
  };
  const aligned = choices(
    [scan, active, project, count("other", "kept", [group], "n"), join],
    [org],
  );
  assert.equal(aligned.get(org), true);
  assert.equal(aligned.get(dept), false);
  const collision = choices([
    scan,
    active,
    count("other", "raw", [group], "n"),
    { ...join, on: [] },
  ]);
  assert.equal(collision.get(org), false);
  const union = choices([
    scan,
    active,
    count("other", "raw", []),
    { id: "both", op: "union", inputs: ["active", "other"], mode: "all" },
  ]);
  assert.equal(union.get(org), false);
});

test("同名度量、派生列和窗口列不能冒充原始分组", () => {
  const options = choices(
    [
      scan,
      count("active", "raw", [group], "work_location"),
      {
        id: "d",
        op: "derive",
        from: "active",
        cols: { gender: { expr: "'其他'", title: "性别标签" } },
      },
      {
        id: "w",
        op: "window",
        from: "d",
        by: [],
        order: ["work_location desc", `${org} asc`],
        functions: { age_band: { fn: "row_number", title: "排名" } },
      },
    ],
    [org],
  );
  assert.equal(options.get(org), true);
  assert.equal(options.has("work_location"), false);
  assert.equal(options.get("gender"), false);
  assert.equal(options.has("age_band"), false);
});

test("重命名和去重不会把隐藏字段变为筛选条件", () => {
  const options = choices([
    scan,
    { ...project, cols: ["employee_id", "period_month", "department_id as dept_code", org] },
    {
      id: "d",
      op: "dedupe",
      from: "kept",
      by: ["employee_id"],
      order: ["period_month desc"],
      keep: "first",
    },
    count("active", "d", [group, "dept_code"]),
  ]);
  assert.equal(options.has("dept_code"), false);
  assert.equal(options.has("department_id"), false);
  assert.equal(options.get(org), true);
});

test("部门权限下不能用观测侧的组织列筛选或分组", () => {
  const scoped = choices(
    [
      {
        id: "hired",
        op: "scan",
        source: "hire_events",
        time: "during(start_of_year(clock), clock)",
      },
      scan,
      {
        id: "joined",
        op: "left_join",
        left: "hired",
        right: "raw",
        on: ["employee_id"],
        right_prefix: "now_",
        org_attribution: "left",
      },
      count("active", "joined", [group]),
    ],
    [dept],
    {
      ...demo.viewer,
      org_clauses: [{ orgs: [], dept_ids: ["d_eng"] }],
    },
  );
  assert.equal(scoped.has("now_organization_name"), false);
  assert.equal(scoped.get(dept), true);
});

test("跨期存量必需分组不标为可选分组，其余合法维度保持可追加且权限语义不变", () => {
  const unit = compileHybridUnit({
    id: "multi_period_fte",
    title: "各月全职当量占比",
    params: [],
    steps: [
      {
        id: "raw",
        op: "scan",
        source: "employee_snapshot",
        time: "during(start_of_year(clock), clock)",
      },
      {
        id: "members",
        op: "aggregate",
        from: "raw",
        by: [group, org],
        measures: { members: { op: "sum", column: "fte", title: "全职当量" } },
      },
      {
        id: "total",
        op: "aggregate",
        from: "raw",
        by: [group],
        measures: { total: { op: "sum", column: "fte", title: "总全职当量" } },
      },
      { id: "aligned", op: "left_join", left: "members", right: "total", on: [group] },
      {
        id: "out",
        op: "derive",
        from: "aligned",
        cols: { share: { expr: "safe_div(members, total)", title: "占比", value_unit: "percent" } },
      },
    ],
  });
  const checked = typeCheck({ ...demo, unit, group_by: ["period_month"] });
  assert.equal(checked.ok, true);
  if (!checked.ok) return;
  assert.deepEqual([...checked.checked.fixed_dimensions], [org]);
  assert.deepEqual([...checked.checked.required_dimensions], ["period_month"]);

  const { dimensions } = analysisControls(
    [checked.checked],
    demoSources,
    checked.checked.output_columns,
  );
  const byKey = new Map(dimensions.map((d) => [d.key, d.groupable]));
  assert.equal(byKey.get(org), false);
  assert.equal(byKey.get(dept), true);
  assert.equal(byKey.get("job_level_band"), true);
  assert.equal(byKey.has("period_month"), false);

  // Even when a required key is exposed as a categorical source field, groupKeys still locks it.
  const withCategoricalPeriod = demoSources.map((s) =>
    s.id === "employee_snapshot"
      ? {
          ...s,
          time_column: "other_time",
          columns: s.columns.map((c) =>
            c.name === "period_month" ? { ...c, scalar: "string" as const } : c,
          ),
        }
      : s,
  );
  const exposedColumns = checked.checked.output_columns.map((c) =>
    c.key === "period_month" ? { ...c, scalar: "string" as const } : c,
  );
  const exposed = analysisControls([checked.checked], withCategoricalPeriod, exposedColumns);
  assert.equal(exposed.dimensions.find((d) => d.key === "period_month")?.groupable, false);
  assert.equal(exposed.dimensions.find((d) => d.key === dept)?.groupable, true);
});
