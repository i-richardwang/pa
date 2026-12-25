import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeGroupBy,
  type CardHierarchy,
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  describeFilter,
  type KernelOrgDirectoryView,
  type MetricUse,
  regroupable,
  type ScalarType,
  type ViewFilter,
} from "@pa/kernel/protocol";
import { cardVisit } from "../src/card_host.ts";
import {
  allDrillBacks,
  allDrills,
  buildFilter,
  canDrillNullCell,
  columnTitle,
  drillBackFromHistory,
  drillPatch,
  drillUnit,
  filterMode,
  filterModes,
  filterValues,
  metricTitle,
  orgDrill,
  orgDrillBack,
  orgScopeLabel,
  parseFilterValue,
  parseFilterValues,
  parseLimit,
  pruneDrillHistory,
  recordDrillHistory,
  resolveDrillTarget,
  sortable,
  upsertViewFilter,
} from "../src/view_edit.ts";
import { cardOf, headcount, leavers, use } from "./_reading.ts";

/** The card's one metric, called with `bound_args`. */
const called = (bound_args: MetricUse["bound_args"]) => ({
  reading: cardOf(use("hc", "hc", headcount, { key: "hc", measure_key: "hc", bound_args })),
});
const by = (value: unknown) => ({ by: { title: "分组维度", type: "dimensions", value } }) as const;

function card(patch: Partial<CrystalBoxPayload> = {}): CrystalBoxPayload {
  return {
    view_spec: {
      id: "v",
      title: "在职人数",
      space: "personal",
      metrics: [{ unit_id: "hc" }],
      group_by: ["org"],
    },
    columns: [
      { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
      { key: "hc", title: "在职人数", scalar: "number", role: "measure", suppressible: true },
    ],
    rows: [
      { org: { value: "A" }, hc: { value: 1 } },
      { org: { value: "B" }, hc: { value: 2 } },
    ],
    ...called(by(["org"])),
    ...patch,
  } as CrystalBoxPayload;
}

const view = (patch: Partial<CrystalBoxPayload["view_spec"]>) =>
  card({
    view_spec: { ...card().view_spec, ...patch },
    ...(patch.group_by && {
      columns: [
        ...patch.group_by.map((key) => ({
          key,
          title: key,
          scalar: "string" as const,
          role: "dimension" as const,
          suppressible: false,
        })),
        card().columns[1]!,
      ],
      ...called(by(patch.group_by)),
    }),
  });

const edit = () => undefined;
const dim = (key: string, title: string, groupable = true): CrystalDimensionOption => ({
  key,
  title,
  scalar: "string",
  groupable,
});
const tiers = [dim("org", "组织"), dim("dept_1", "一级部门"), dim("dept_2", "二级部门")];
const hierarchy = tiers.map((d) => d.key);

test("可选分组按视图指定，即使选择不分组；固定分组来自结果维度", () => {
  assert.deepEqual(activeGroupBy(view({ group_by: ["dept_1"] })), ["dept_1"]);
  assert.deepEqual(activeGroupBy(view({ group_by: [] })), []);
  assert.deepEqual(activeGroupBy(card(called(by([])))), ["org"]);
  const fixed = view({ group_by: undefined });
  fixed.columns.push({ ...fixed.columns[0]!, key: "level", title: "职级" });
  assert.deepEqual(activeGroupBy(fixed), ["org", "level"]);
});

test("列标题优先取宿主维度，再取结果列，最后退回列名", () => {
  const { columns } = card();
  assert.equal(columnTitle("org", [dim("org", "事业部")], columns), "事业部");
  assert.equal(columnTitle("org", undefined, columns), "组织");
  assert.equal(columnTitle("unknown", [], columns), "unknown");
});

test("成员筛选的增改只替换同列的 eq/in，其余筛选原样保留", () => {
  const kept = [
    { column: "a", op: "neq", value: 3 },
    { column: "a", op: "gte", value: 1 },
  ] as const;
  assert.deepEqual(upsertViewFilter(kept, "a", []), [...kept]);
  const one = upsertViewFilter([], "city", ["上海"]);
  assert.deepEqual(one, [{ column: "city", op: "eq", value: "上海" }]);
  const two = upsertViewFilter(one, "level", ["高级", "专家"]);
  assert.deepEqual(two, [
    { column: "city", op: "eq", value: "上海" },
    { column: "level", op: "in", values: ["高级", "专家"] },
  ]);
  assert.deepEqual(upsertViewFilter(two, "city", []), [
    { column: "level", op: "in", values: ["高级", "专家"] },
  ]);
});

test("组织下钻逐级向下：从最深的已分组层级进入下一可分组层级，到底或无编辑能力即无", () => {
  const host = { edit, orgHierarchy: hierarchy, dimensions: tiers };
  assert.deepEqual(orgDrill(card(), host), {
    column: "org",
    next: { key: "dept_1", title: "一级部门" },
  });
  assert.deepEqual(orgDrill(view({ group_by: ["dept_1"] }), host), {
    column: "dept_1",
    next: { key: "dept_2", title: "二级部门" },
  });
  assert.equal(orgDrill(view({ group_by: ["dept_2"] }), host), undefined);
  assert.equal(orgDrill(view({ group_by: ["city"] }), host), undefined);
  assert.equal(orgDrill(view({ group_by: [] }), host), undefined);
  // A level the viewer cannot group by is stepped over.
  assert.deepEqual(
    orgDrill(card(), {
      ...host,
      dimensions: [tiers[0]!, dim("dept_1", "一级部门", false), tiers[2]!],
    })?.next,
    { key: "dept_2", title: "二级部门" },
  );
  assert.equal(orgDrill(card(), { ...host, edit: undefined }), undefined);
  assert.equal(orgDrill(card(), { edit, dimensions: tiers }), undefined);
  assert.equal(orgDrill(card(), { ...host, orgHierarchy: ["org"] }), undefined);
  // A metric whose grouping is part of its definition cannot be regrouped, so it has no drill.
  assert.equal(orgDrill(card(called({})), host), undefined);
});

test("分组可改当且仅当卡片里的每个指标都声明了维度参数", () => {
  assert.equal(regroupable(card()), true);
  assert.equal(regroupable(card(called({}))), false);
  const level = { title: "职级", type: "string", value: "P5" } as const;
  assert.equal(regroupable(card(called({ level }))), false);
  const both = (rate: MetricUse["bound_args"]) =>
    card({
      reading: cardOf(
        use("hc", "hc", headcount, { key: "hc", bound_args: by(["org"]) }),
        use("rate", "rate", leavers, { key: "rate", bound_args: rate }),
      ),
    });
  assert.equal(regroupable(both(by(["org"]))), true);
  assert.equal(regroupable(both({ level })), false);
});

test("下钻补丁换掉被下钻的分组层级并钉住所点的值，其余分组与筛选不动", () => {
  const payload = view({
    group_by: ["org", "city"],
    filters: [
      { column: "level", op: "eq", value: "高级" },
      { column: "org", op: "in", values: ["A", "B"] },
    ],
  });
  const drill = orgDrill(payload, { edit, orgHierarchy: hierarchy, dimensions: tiers })!;
  assert.deepEqual(drillPatch(payload, drill, "A"), {
    group_by: ["dept_1", "city"],
    filters: [
      { column: "level", op: "eq", value: "高级" },
      { column: "org", op: "eq", value: "A" },
    ],
  });
});

test("返回上级从视图本身读出：按下级分组且钉住了一个上级取值", () => {
  const host = { edit, orgHierarchy: hierarchy, dimensions: tiers };
  const pinned = { column: "org", op: "eq", value: "A" } as const;
  const other = { column: "level", op: "eq", value: "高级" } as const;
  const drilled = view({ group_by: ["dept_1", "city"], filters: [other, pinned] });
  assert.deepEqual(orgDrillBack(drilled, host), {
    value: "A",
    level: "一级部门",
    parent: "组织",
    patch: { group_by: ["org", "city"], filters: [other] },
  });
  // Two levels down, the way back leads to the nearest pinned level.
  const deep = view({
    group_by: ["dept_2"],
    filters: [pinned, { column: "dept_1", op: "eq", value: "研发" }],
  });
  assert.deepEqual(orgDrillBack(deep, host)?.patch, {
    group_by: ["dept_1"],
    filters: [pinned],
  });
  // The exact round trip of a drill.
  const top = card();
  const down = drillPatch(top, orgDrill(top, host)!, "A");
  assert.deepEqual(orgDrillBack(view(down), host)?.patch, { group_by: ["org"], filters: [] });

  assert.equal(orgDrillBack(card(), host), undefined);
  assert.equal(orgDrillBack(view({ group_by: ["dept_1"] }), host), undefined);
  assert.equal(
    orgDrillBack(
      view({ group_by: ["dept_1"], filters: [{ column: "org", op: "in", values: ["A", "B"] }] }),
      host,
    ),
    undefined,
  );
  assert.equal(
    orgDrillBack(view({ group_by: ["org", "dept_1"], filters: [pinned] }), host),
    undefined,
  );
  assert.equal(orgDrillBack(drilled, { ...host, edit: undefined }), undefined);
  // A grouping the metric fixes cannot be changed in either direction.
  assert.equal(orgDrillBack({ ...drilled, ...called({}) }, host), undefined);
  // A parent that is not groupable or is already an intrinsic output axis cannot be drilled back into.
  assert.equal(
    orgDrillBack(drilled, {
      ...host,
      dimensions: [dim("org", "组织", false), tiers[1]!, tiers[2]!],
    }),
    undefined,
  );
  const withIntrinsicOrg = card({
    view_spec: {
      ...card().view_spec,
      group_by: ["dept_1"],
      filters: [pinned],
    },
    columns: [
      { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
      {
        key: "dept_1",
        title: "一级部门",
        scalar: "string",
        role: "dimension",
        suppressible: false,
      },
      { key: "hc", title: "在职人数", scalar: "number", role: "measure", suppressible: true },
    ],
    ...called(by(["dept_1"])),
  });
  assert.equal(orgDrillBack(withIntrinsicOrg, host), undefined);
  assert.deepEqual(orgDrill(withIntrinsicOrg, host), {
    column: "dept_1",
    next: { key: "dept_2", title: "二级部门" },
  });
});

test("通用多层级下钻与返回支持非组织层级（如职族→职位名称）及从 payload.controls 读取", () => {
  const jobDims = [
    dim("org", "组织"),
    dim("dept_1", "部门"),
    dim("job_family_name", "职族"),
    dim("job_title", "职位名称"),
  ];
  const hierarchies: CardHierarchy[] = [
    { id: "org", title: "组织架构", levels: ["org", "dept_1"] },
    { id: "job", title: "职务体系", levels: ["job_family_name", "job_title"] },
  ];
  const byJobFamily = view({ group_by: ["job_family_name"] });
  const drill = orgDrill(byJobFamily, { edit, hierarchies, dimensions: jobDims });
  assert.deepEqual(drill, {
    column: "job_family_name",
    next: { key: "job_title", title: "职位名称" },
  });
  const down = drillPatch(byJobFamily, drill!, "软件工程");
  assert.deepEqual(down, {
    group_by: ["job_title"],
    filters: [{ column: "job_family_name", op: "eq", value: "软件工程" }],
  });
  const drilled = view(down);
  assert.deepEqual(orgDrillBack(drilled, { edit, hierarchies, dimensions: jobDims }), {
    value: "软件工程",
    level: "职位名称",
    parent: "职族",
    patch: { group_by: ["job_family_name"], filters: [] },
  });

  // Also reads hierarchies from payload.controls when host omits them.
  const withControls = {
    ...byJobFamily,
    controls: {
      dimensions: jobDims,
      org_hierarchy: ["org", "dept_1"],
      hierarchies,
      membership_only: false,
    },
  };
  assert.deepEqual(orgDrill(withControls, { edit }), {
    column: "job_family_name",
    next: { key: "job_title", title: "职位名称" },
  });
});

test("非均衡树可选层自动跳过：有中间层下钻到中间层，无中间层自动跳过并可一步返回", () => {
  const unbalancedDims = [
    dim("organization_name", "事业部"),
    dim("dept_set", "部门集"),
    dim("org_l1", "一级部门"),
    dim("org_l2", "二级部门"),
  ];
  const hierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "dept_set", "org_l1", "org_l2"],
      level_tiers: {
        organization_name: "organization",
        dept_set: "dept_set",
        org_l1: "org_l1",
        org_l2: "org_l2",
      },
    },
  ];
  const orgDirectory: KernelOrgDirectoryView = {
    organizations: ["产品与技术事业部", "企业职能中心", "空白事业部"],
    departments: [
      {
        department_id: "tech",
        department_name: "产品与技术事业部",
        department_id_path: "/tech/",
        organization: "产品与技术事业部",
        parent_id: null,
        tier_key: "organization",
        tier_label: "事业部",
        represents_org: "产品与技术事业部",
      },
      {
        department_id: "tech_set",
        department_name: "核心研发群",
        department_id_path: "/tech/tech_set/",
        organization: "产品与技术事业部",
        parent_id: "tech",
        tier_key: "dept_set",
        tier_label: "部门集",
      },
      {
        department_id: "eng",
        department_name: "工程研发",
        department_id_path: "/tech/tech_set/eng/",
        organization: "产品与技术事业部",
        parent_id: "tech_set",
        tier_key: "org_l1",
        tier_label: "一级部门",
      },
      {
        department_id: "corp",
        department_name: "企业职能中心",
        department_id_path: "/corp/",
        organization: "企业职能中心",
        parent_id: null,
        tier_key: "organization",
        tier_label: "事业部",
        represents_org: "企业职能中心",
      },
      {
        department_id: "finance",
        department_name: "财务部",
        department_id_path: "/corp/finance/",
        organization: "企业职能中心",
        parent_id: "corp",
        tier_key: "org_l1",
        tier_label: "一级部门",
      },
      {
        department_id: "empty_bu",
        department_name: "空白事业部",
        department_id_path: "/empty_bu/",
        organization: "空白事业部",
        parent_id: null,
        tier_key: "organization",
        tier_label: "事业部",
        represents_org: "空白事业部",
      },
    ],
  };

  const host = { edit, hierarchies, dimensions: unbalancedDims };
  const top = view({ group_by: ["organization_name"] });
  const drill = orgDrill(top, host)!;
  assert.equal(drill.column, "organization_name");
  assert.deepEqual(drill.next, { key: "dept_set", title: "部门集" });
  assert.equal(drill.candidates?.length, 3);

  // Org with dept_set children drills into dept_set.
  assert.deepEqual(drillPatch(top, drill, "产品与技术事业部", orgDirectory), {
    group_by: ["dept_set"],
    filters: [{ column: "organization_name", op: "eq", value: "产品与技术事业部" }],
  });

  // Org without dept_set children skips dept_set and lands straight on org_l1.
  const skipped = drillPatch(top, drill, "企业职能中心", orgDirectory);
  assert.deepEqual(skipped, {
    group_by: ["org_l1"],
    filters: [{ column: "organization_name", op: "eq", value: "企业职能中心" }],
  });

  // One-step drill back from org_l1 returns directly to organization_name.
  assert.deepEqual(orgDrillBack(view(skipped), host), {
    value: "企业职能中心",
    level: "一级部门",
    parent: "事业部",
    patch: { group_by: ["organization_name"], filters: [] },
  });

  // Without orgDirectory (3-arg call) or for a node with no descendants, falls back to next1.
  assert.deepEqual(drillPatch(top, drill, "企业职能中心"), {
    group_by: ["dept_set"],
    filters: [{ column: "organization_name", op: "eq", value: "企业职能中心" }],
  });
  assert.deepEqual(drillPatch(top, drill, "空白事业部", orgDirectory), {
    group_by: ["dept_set"],
    filters: [{ column: "organization_name", op: "eq", value: "空白事业部" }],
  });
});

test("同名部门跳层按 org_scope 与上级 eq/in 筛选消歧，无法消歧且结构冲突时保守不跳层", () => {
  const dims = [
    dim("organization_name", "事业部"),
    dim("region_name", "大区"),
    dim("dept_set", "部门集"),
    dim("org_l1", "一级部门"),
  ];
  const hierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "region_name", "dept_set", "org_l1"],
      level_tiers: {
        organization_name: "organization",
        region_name: "region",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
  ];
  const orgDirectory: KernelOrgDirectoryView = {
    organizations: ["组织A", "组织B"],
    departments: [
      {
        department_id: "org_a",
        department_name: "组织A",
        department_id_path: "/org_a/",
        organization: "组织A",
        parent_id: null,
        tier_key: "organization",
        represents_org: "组织A",
      },
      {
        department_id: "region_a",
        department_name: "华东大区",
        department_id_path: "/org_a/region_a/",
        organization: "组织A",
        parent_id: "org_a",
        tier_key: "region",
      },
      {
        department_id: "l1_a",
        department_name: "直属一级部",
        department_id_path: "/org_a/region_a/l1_a/",
        organization: "组织A",
        parent_id: "region_a",
        tier_key: "org_l1",
      },
      {
        department_id: "org_b",
        department_name: "组织B",
        department_id_path: "/org_b/",
        organization: "组织B",
        parent_id: null,
        tier_key: "organization",
        represents_org: "组织B",
      },
      {
        department_id: "region_b",
        department_name: "华东大区",
        department_id_path: "/org_b/region_b/",
        organization: "组织B",
        parent_id: "org_b",
        tier_key: "region",
      },
      {
        department_id: "set_b",
        department_name: "平台部门集",
        department_id_path: "/org_b/region_b/set_b/",
        organization: "组织B",
        parent_id: "region_b",
        tier_key: "dept_set",
      },
      {
        department_id: "l1_b",
        department_name: "平台研发部",
        department_id_path: "/org_b/region_b/set_b/l1_b/",
        organization: "组织B",
        parent_id: "set_b",
        tier_key: "org_l1",
      },
    ],
  };
  const host = { edit, hierarchies, dimensions: dims };

  // Without narrowing, 组织A's 华东大区 wants org_l1 while 组织B's 华东大区 has dept_set -> conflict -> conservatively stay on dept_set.
  const ambiguous = view({ group_by: ["region_name"] });
  const drillAmbiguous = orgDrill(ambiguous, host)!;
  assert.deepEqual(resolveDrillTarget(ambiguous, drillAmbiguous, "华东大区", orgDirectory), {
    key: "dept_set",
    title: "部门集",
  });

  // Narrowed by coarser eq filter to 组织A -> unambiguously skips dept_set to org_l1.
  const filteredA = view({
    group_by: ["region_name"],
    filters: [{ column: "organization_name", op: "eq", value: "组织A" }],
  });
  const drillA = orgDrill(filteredA, host)!;
  assert.deepEqual(resolveDrillTarget(filteredA, drillA, "华东大区", orgDirectory), {
    key: "org_l1",
    title: "一级部门",
  });
  assert.deepEqual(drillPatch(filteredA, drillA, "华东大区", orgDirectory), {
    group_by: ["org_l1"],
    filters: [
      { column: "organization_name", op: "eq", value: "组织A" },
      { column: "region_name", op: "eq", value: "华东大区" },
    ],
  });

  // Narrowed by coarser in filter to 组织B -> lands on dept_set.
  const filteredB = view({
    group_by: ["region_name"],
    filters: [{ column: "organization_name", op: "in", values: ["组织B"] }],
  });
  assert.deepEqual(
    resolveDrillTarget(filteredB, orgDrill(filteredB, host)!, "华东大区", orgDirectory),
    { key: "dept_set", title: "部门集" },
  );

  // Narrowed by org_scope (organizations) to 组织A -> skips to org_l1.
  const scopedOrgA = view({
    group_by: ["region_name"],
    org_scope: [{ kind: "scoped", organizations: ["组织A"] }],
  });
  assert.deepEqual(
    resolveDrillTarget(scopedOrgA, orgDrill(scopedOrgA, host)!, "华东大区", orgDirectory),
    { key: "org_l1", title: "一级部门" },
  );

  // Narrowed by org_scope (department_ids) even with pruned ancestor in partial directory -> matches department_id_path.
  const prunedDirectory: KernelOrgDirectoryView = {
    organizations: [],
    departments: orgDirectory.departments.filter((d) => d.department_id !== "org_a"),
  };
  const scopedDeptA = view({
    group_by: ["region_name"],
    org_scope: [{ kind: "scoped", department_ids: ["org_a"] }],
  });
  assert.deepEqual(
    resolveDrillTarget(scopedDeptA, orgDrill(scopedDeptA, host)!, "华东大区", prunedDirectory),
    { key: "org_l1", title: "一级部门" },
  );
});

test("混合分支空值直属行下钻与返回：is_null 进下一层并可退回，匿名源禁止空值下钻", () => {
  const dims = [
    dim("organization_name", "事业部"),
    dim("dept_set", "部门集"),
    dim("org_l1", "一级部门"),
  ];
  const hierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "dept_set", "org_l1"],
      level_tiers: {
        organization_name: "organization",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
  ];
  const host = { edit, hierarchies, dimensions: dims };

  // At intermediate tier dept_set under CTO, null cell (direct org_l1) can drill via is_null.
  const atDeptSet = view({
    group_by: ["dept_set"],
    filters: [{ column: "organization_name", op: "eq", value: "CTO" }],
  });
  const drill = orgDrill(atDeptSet, host)!;
  assert.equal(drill.allowNull, true);
  assert.equal(drillUnit({ raw: null }), undefined);
  assert.equal(canDrillNullCell({ raw: null }, drill), true);
  assert.equal(canDrillNullCell({ raw: null, suppressed: true }, drill), false);
  assert.deepEqual(resolveDrillTarget(atDeptSet, drill, null), {
    key: "org_l1",
    title: "一级部门",
  });

  const downNull = drillPatch(atDeptSet, drill, null);
  assert.deepEqual(downNull, {
    group_by: ["org_l1"],
    filters: [
      { column: "organization_name", op: "eq", value: "CTO" },
      { column: "dept_set", op: "is_null" },
    ],
  });

  // Returning from is_null removes only the is_null filter and restores dept_set.
  const drilledNull = view(downNull);
  assert.deepEqual(allDrillBacks(drilledNull, host), [
    {
      value: "直属（无部门集）",
      level: "一级部门",
      parent: "部门集",
      patch: {
        group_by: ["dept_set"],
        filters: [{ column: "organization_name", op: "eq", value: "CTO" }],
      },
    },
  ]);

  // Membership-only (anonymous source) forbids is_null drilldown.
  const anonDrill = orgDrill(atDeptSet, { ...host, membershipOnly: true })!;
  assert.equal(anonDrill.allowNull, undefined);
  assert.equal(canDrillNullCell({ raw: null }, anonDrill), false);

  const controlsAnonPayload = {
    ...atDeptSet,
    controls: {
      dimensions: dims,
      org_hierarchy: ["organization_name", "dept_set", "org_l1"],
      hierarchies,
      membership_only: true,
    },
  };
  assert.equal(orgDrill(controlsAnonPayload, { edit })?.allowNull, undefined);
});

test("多层级双轴并存：allDrills 返回独立下钻，allDrillBacks 返回独立返回且互不干扰", () => {
  const dims = [
    dim("organization_name", "事业部"),
    dim("department_name", "部门"),
    dim("job_family_name", "职族"),
    dim("job_title", "职位名称"),
  ];
  const hierarchies: CardHierarchy[] = [
    { id: "org", title: "组织架构", levels: ["organization_name", "department_name"] },
    { id: "job", title: "职务体系", levels: ["job_family_name", "job_title"] },
  ];
  const host = { edit, hierarchies, dimensions: dims };

  const crossed = view({ group_by: ["organization_name", "job_family_name"] });
  const drills = allDrills(crossed, host);
  assert.deepEqual(drills, [
    { column: "organization_name", next: { key: "department_name", title: "部门" } },
    { column: "job_family_name", next: { key: "job_title", title: "职位名称" } },
  ]);

  const afterOrg = view(drillPatch(crossed, drills[0]!, "产品与技术事业部"));
  const afterBoth = view(drillPatch(afterOrg, allDrills(afterOrg, host)[0]!, "软件工程"));
  assert.deepEqual(afterBoth.view_spec.group_by, ["department_name", "job_title"]);

  const backs = allDrillBacks(afterBoth, host);
  assert.deepEqual(backs, [
    {
      value: "产品与技术事业部",
      level: "部门",
      parent: "事业部",
      patch: {
        group_by: ["organization_name", "job_title"],
        filters: [{ column: "job_family_name", op: "eq", value: "软件工程" }],
      },
    },
    {
      value: "软件工程",
      level: "职位名称",
      parent: "职族",
      patch: {
        group_by: ["department_name", "job_family_name"],
        filters: [{ column: "organization_name", op: "eq", value: "产品与技术事业部" }],
      },
    },
  ]);
  // Returning 职族 keeps department_name and organization_name filter untouched.
  assert.deepEqual(backs[1]!.patch, {
    group_by: ["department_name", "job_family_name"],
    filters: [{ column: "organization_name", op: "eq", value: "产品与技术事业部" }],
  });
});

test("下钻只认真实的文本与布尔取值：空值、受保护、空串与数字取值不可下钻", () => {
  assert.equal(drillUnit({ raw: "研发" }), "研发");
  // A unit may carry the very name the card gives to groups without one.
  assert.equal(drillUnit({ raw: "未分类" }), "未分类");
  assert.equal(drillUnit({ raw: true }), true);
  assert.equal(drillUnit({ raw: false }), false);
  for (const cell of [
    { raw: null },
    { raw: "" },
    { raw: null, suppressed: true },
    { raw: "研发", suppressed: true },
    { raw: true, suppressed: true },
    { raw: false, suppressed: true },
    { raw: 7 },
  ])
    assert.equal(drillUnit(cell), undefined, JSON.stringify(cell));
});

test("范围限定到后代部门时的同名祖先跳层消歧：按子树交集过滤候选与后代层级（5 行真值表）", () => {
  const dims = [
    dim("organization_name", "事业部"),
    dim("region_name", "大区"),
    dim("dept_set", "部门集"),
    dim("org_l1", "一级部门"),
  ];
  const hierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "region_name", "dept_set", "org_l1"],
      level_tiers: {
        organization_name: "organization",
        region_name: "region",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
  ];
  // A -> 华东 -> 甲部门; B -> 华东 -> 乙部门集 -> 乙部门
  const orgDirectory: KernelOrgDirectoryView = {
    organizations: ["A", "B"],
    departments: [
      {
        department_id: "org_a",
        department_name: "A",
        department_id_path: "/org_a/",
        organization: "A",
        parent_id: null,
        tier_key: "organization",
        represents_org: "A",
      },
      {
        department_id: "region_a",
        department_name: "华东",
        department_id_path: "/org_a/region_a/",
        organization: "A",
        parent_id: "org_a",
        tier_key: "region",
      },
      {
        department_id: "dept_jia",
        department_name: "甲部门",
        department_id_path: "/org_a/region_a/dept_jia/",
        organization: "A",
        parent_id: "region_a",
        tier_key: "org_l1",
      },
      {
        department_id: "org_b",
        department_name: "B",
        department_id_path: "/org_b/",
        organization: "B",
        parent_id: null,
        tier_key: "organization",
        represents_org: "B",
      },
      {
        department_id: "region_b",
        department_name: "华东",
        department_id_path: "/org_b/region_b/",
        organization: "B",
        parent_id: "org_b",
        tier_key: "region",
      },
      {
        department_id: "set_yi",
        department_name: "乙部门集",
        department_id_path: "/org_b/region_b/set_yi/",
        organization: "B",
        parent_id: "region_b",
        tier_key: "dept_set",
      },
      {
        department_id: "dept_yi",
        department_name: "乙部门",
        department_id_path: "/org_b/region_b/set_yi/dept_yi/",
        organization: "B",
        parent_id: "set_yi",
        tier_key: "org_l1",
      },
    ],
  };
  const host = { edit, hierarchies, dimensions: dims };

  const cases: Array<{
    name: string;
    org_scope: CrystalBoxPayload["view_spec"]["org_scope"];
    expected: { key: string; title: string };
  }> = [
    {
      name: "[A] → 一级部门",
      org_scope: [{ kind: "scoped", organizations: ["A"] }],
      expected: { key: "org_l1", title: "一级部门" },
    },
    {
      name: "[A, B] → 部门集",
      org_scope: [{ kind: "scoped", organizations: ["A", "B"] }],
      expected: { key: "dept_set", title: "部门集" },
    },
    {
      name: "[A, 乙部门集] → 部门集",
      org_scope: [{ kind: "scoped", organizations: ["A"], department_ids: ["set_yi"] }],
      expected: { key: "dept_set", title: "部门集" },
    },
    {
      name: "[A, 乙部门] → 部门集",
      org_scope: [{ kind: "scoped", organizations: ["A"], department_ids: ["dept_yi"] }],
      expected: { key: "dept_set", title: "部门集" },
    },
    {
      name: "[仅甲部门] → 一级部门",
      org_scope: [{ kind: "scoped", department_ids: ["dept_jia"] }],
      expected: { key: "org_l1", title: "一级部门" },
    },
  ];
  for (const c of cases) {
    const payload = view({ group_by: ["region_name"], org_scope: c.org_scope });
    const drill = orgDrill(payload, host)!;
    assert.deepEqual(resolveDrillTarget(payload, drill, "华东", orgDirectory), c.expected, c.name);
  }

  // Only descendants within scope are counted: adding a direct org_l1 under B's 华东 and scoping only to it skips dept_set.
  const withDirectUnderB: KernelOrgDirectoryView = {
    ...orgDirectory,
    departments: [
      ...orgDirectory.departments,
      {
        department_id: "dept_bing",
        department_name: "丙部门",
        department_id_path: "/org_b/region_b/dept_bing/",
        organization: "B",
        parent_id: "region_b",
        tier_key: "org_l1",
      },
    ],
  };
  const scopedBing = view({
    group_by: ["region_name"],
    org_scope: [{ kind: "scoped", department_ids: ["dept_bing"] }],
  });
  assert.deepEqual(
    resolveDrillTarget(scopedBing, orgDrill(scopedBing, host)!, "华东", withDirectUnderB),
    { key: "org_l1", title: "一级部门" },
  );
});

test("多子句先求节点交集再补齐祖先：无合法叶子的中间部门集被排除", () => {
  const dims = [dim("region_name", "大区"), dim("dept_set", "部门集"), dim("org_l1", "一级部门")];
  const hierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["region_name", "dept_set", "org_l1"],
      level_tiers: {
        region_name: "region",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
  ];
  // 华东大区 -> [甲部门, 部门集 -> [乙部门, 丙部门]]
  const orgDirectory: KernelOrgDirectoryView = {
    organizations: [],
    departments: [
      {
        department_id: "region_hd",
        department_name: "华东大区",
        department_id_path: "/region_hd/",
        organization: null,
        parent_id: null,
        tier_key: "region",
      },
      {
        department_id: "dept_jia",
        department_name: "甲部门",
        department_id_path: "/region_hd/dept_jia/",
        organization: null,
        parent_id: "region_hd",
        tier_key: "org_l1",
      },
      {
        department_id: "set_mid",
        department_name: "部门集",
        department_id_path: "/region_hd/set_mid/",
        organization: null,
        parent_id: "region_hd",
        tier_key: "dept_set",
      },
      {
        department_id: "dept_yi",
        department_name: "乙部门",
        department_id_path: "/region_hd/set_mid/dept_yi/",
        organization: null,
        parent_id: "set_mid",
        tier_key: "org_l1",
      },
      {
        department_id: "dept_bing",
        department_name: "丙部门",
        department_id_path: "/region_hd/set_mid/dept_bing/",
        organization: null,
        parent_id: "set_mid",
        tier_key: "org_l1",
      },
    ],
  };
  const host = { edit, hierarchies, dimensions: dims };

  // [甲部门, 乙部门] ∩ [甲部门, 丙部门] = {甲部门} -> 部门集无任何合法叶子，点击华东大区直接跳过部门集进入一级部门。
  const disjointUnderSet = view({
    group_by: ["region_name"],
    org_scope: [
      { kind: "scoped", department_ids: ["dept_jia", "dept_yi"] },
      { kind: "scoped", department_ids: ["dept_jia", "dept_bing"] },
    ],
  });
  const drillDisjoint = orgDrill(disjointUnderSet, host)!;
  assert.deepEqual(resolveDrillTarget(disjointUnderSet, drillDisjoint, "华东大区", orgDirectory), {
    key: "org_l1",
    title: "一级部门",
  });

  // [甲部门, 乙部门] ∩ [乙部门, 丙部门] = {乙部门} -> 乙部门在部门集下，点击华东大区保留部门集。
  const overlapUnderSet = view({
    group_by: ["region_name"],
    org_scope: [
      { kind: "scoped", department_ids: ["dept_jia", "dept_yi"] },
      { kind: "scoped", department_ids: ["dept_yi", "dept_bing"] },
    ],
  });
  assert.deepEqual(
    resolveDrillTarget(overlapUnderSet, orgDrill(overlapUnderSet, host)!, "华东大区", orgDirectory),
    { key: "dept_set", title: "部门集" },
  );
});

test("大目录性能基准：5000 节点 × 500 选中部门 × 500 可下钻标签在百毫秒内准确解析", () => {
  const dims = [dim("region_name", "大区"), dim("dept_set", "部门集"), dim("org_l1", "一级部门")];
  const hierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["region_name", "dept_set", "org_l1"],
      level_tiers: {
        region_name: "region",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
  ];
  // 500 regions × 10 nodes each = 5000 nodes.
  // Even regions have direct org_l1 selected; odd regions have dept_set -> org_l1 selected.
  const departments: KernelOrgDirectoryView["departments"] = [];
  const selectedDeptIds: string[] = [];
  for (let r = 0; r < 500; r++) {
    const regionId = `region_${r}`;
    departments.push({
      department_id: regionId,
      department_name: `大区_${r}`,
      department_id_path: `/${regionId}/`,
      organization: "集团",
      parent_id: null,
      tier_key: "region",
    });
    const setId = `set_${r}`;
    departments.push({
      department_id: setId,
      department_name: `部门集_${r}`,
      department_id_path: `/${regionId}/${setId}/`,
      organization: "集团",
      parent_id: regionId,
      tier_key: "dept_set",
    });
    const directId = `direct_${r}`;
    departments.push({
      department_id: directId,
      department_name: `直属部_${r}`,
      department_id_path: `/${regionId}/${directId}/`,
      organization: "集团",
      parent_id: regionId,
      tier_key: "org_l1",
    });
    const nestedId = `nested_${r}`;
    departments.push({
      department_id: nestedId,
      department_name: `子部门_${r}`,
      department_id_path: `/${regionId}/${setId}/${nestedId}/`,
      organization: "集团",
      parent_id: setId,
      tier_key: "org_l1",
    });
    selectedDeptIds.push(r % 2 === 0 ? directId : nestedId);
    for (let extra = 0; extra < 6; extra++) {
      const extraId = `extra_${r}_${extra}`;
      departments.push({
        department_id: extraId,
        department_name: `附属组_${r}_${extra}`,
        department_id_path: `/${regionId}/${setId}/${nestedId}/${extraId}/`,
        organization: "集团",
        parent_id: nestedId,
        tier_key: "org_l2",
      });
    }
  }
  assert.equal(departments.length, 5000);
  assert.equal(selectedDeptIds.length, 500);

  const orgDirectory: KernelOrgDirectoryView = { organizations: ["集团"], departments };
  const host = { edit, hierarchies, dimensions: dims };
  const payload = view({
    group_by: ["region_name"],
    org_scope: [{ kind: "scoped", department_ids: selectedDeptIds }],
  });
  const drill = orgDrill(payload, host)!;

  const start = performance.now();
  for (let r = 0; r < 500; r++) {
    const target = resolveDrillTarget(payload, drill, `大区_${r}`, orgDirectory);
    assert.deepEqual(
      target,
      r % 2 === 0 ? { key: "org_l1", title: "一级部门" } : { key: "dept_set", title: "部门集" },
    );
  }
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 1000, `5000 节点 × 500 标签解析耗时过长：${elapsedMs.toFixed(1)}ms`);
});

test("CardVisit 将下钻路径显式绑定到单次访问：同 run_id 互不覆盖，单凭 payload 默认空路径且自动剪枝", () => {
  const dims = [dim("org", "组织"), dim("dept_1", "一级部门")];
  const host = { edit, orgHierarchy: ["org", "dept_1"], dimensions: dims };
  const clock = { kind: "point" as const, at: "2026-10" };
  const run0: CrystalBoxPayload = {
    ...view({
      group_by: ["org"],
      filters: [{ column: "org", op: "in", values: ["A", "B"] }],
    }),
    run_id: "run_0",
    clock,
  };
  const drill = orgDrill(run0, host)!;
  const patch = drillPatch(run0, drill, "A");
  const nextHistory = recordDrillHistory([], run0, drill, "A", host);

  const sharedPayload: CrystalBoxPayload = {
    ...view(patch),
    run_id: "run_dedup_R",
    clock,
  };
  // Bare payload defaults to empty drillPath (never guesses history from run_id).
  const statelessVisit = cardVisit(sharedPayload);
  assert.deepEqual(statelessVisit.drillPath, []);
  // Drilled visit pointing to the exact same payload and run_id preserves its own drillPath.
  const drilledVisit = cardVisit(sharedPayload, pruneDrillHistory(nextHistory, sharedPayload));
  assert.notEqual(drilledVisit, statelessVisit);
  assert.equal(drilledVisit.drillPath.length, 1);
  assert.deepEqual(orgDrillBack(drilledVisit.payload, host, drilledVisit.drillPath)?.patch, {
    group_by: ["org"],
    filters: [{ column: "org", op: "in", values: ["A", "B"] }],
  });
  assert.deepEqual(orgDrillBack(statelessVisit.payload, host, statelessVisit.drillPath)?.patch, {
    group_by: ["org"],
    filters: [],
  });
  // Changing grouping or clearing the applied filter prunes stale drill entries to empty.
  const changedGrouping: CrystalBoxPayload = {
    ...sharedPayload,
    view_spec: { ...sharedPayload.view_spec, group_by: ["org"] },
  };
  assert.deepEqual(pruneDrillHistory(drilledVisit.drillPath, changedGrouping), []);
});

test("上级列被裁掉（trimmed_coarser）后，裁剪后的第 0 列依然允许空值下钻，匿名源仍禁止", () => {
  const dims = [dim("dept_set", "部门集"), dim("org_l1", "一级部门")];
  const trimmedHierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["dept_set", "org_l1"],
      level_tiers: { dept_set: "dept_set", org_l1: "org_l1" },
      trimmed_coarser: true,
    },
  ];
  const payload = view({ group_by: ["dept_set"] });
  const drill = orgDrill(payload, { edit, hierarchies: trimmedHierarchies, dimensions: dims })!;
  assert.equal(drill.allowNull, true);
  assert.equal(canDrillNullCell({ raw: null }, drill), true);
  assert.deepEqual(drillPatch(payload, drill, null), {
    group_by: ["org_l1"],
    filters: [{ column: "dept_set", op: "is_null" }],
  });

  // Without trimmed_coarser, index 0 does not allow null drill.
  const untrimmed: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["dept_set", "org_l1"],
      level_tiers: { dept_set: "dept_set", org_l1: "org_l1" },
    },
  ];
  assert.equal(
    orgDrill(payload, { edit, hierarchies: untrimmed, dimensions: dims })?.allowNull,
    undefined,
  );
  // Membership-only still forbids null drill even when trimmed_coarser is true.
  assert.equal(
    orgDrill(payload, {
      edit,
      hierarchies: trimmedHierarchies,
      dimensions: dims,
      membershipOnly: true,
    })?.allowNull,
    undefined,
  );
});

test("下钻历史栈无损恢复原有 in/is_null 筛选，且无状态回退按层级深度而非列序选中", () => {
  const dims = [
    dim("organization_name", "事业部"),
    dim("region_name", "大区"),
    dim("dept_set", "部门集"),
    dim("org_l1", "一级部门"),
    dim("job_family_name", "职族"),
    dim("job_title", "职位名称"),
  ];
  const hierarchies: CardHierarchy[] = [
    {
      id: "org",
      title: "组织架构",
      levels: ["organization_name", "region_name", "dept_set", "org_l1"],
      level_tiers: {
        organization_name: "organization",
        region_name: "region",
        dept_set: "dept_set",
        org_l1: "org_l1",
      },
    },
    { id: "job", title: "职务体系", levels: ["job_family_name", "job_title"] },
  ];
  const host = { edit, hierarchies, dimensions: dims };

  // 1. org IN ["A", "B"] dual-axis drill down then back in both orders restores org IN ["A", "B"].
  const initial = view({
    group_by: ["organization_name", "job_family_name"],
    filters: [{ column: "organization_name", op: "in", values: ["A", "B"] }],
  });
  const orgD = allDrills(initial, host)[0]!;
  let history = recordDrillHistory([], initial, orgD, "A", host);
  const afterOrg = view(drillPatch(initial, orgD, "A"));
  const jobD = allDrills(afterOrg, host).find((d) => d.column === "job_family_name")!;
  history = recordDrillHistory(history, afterOrg, jobD, "软件工程", host);
  const afterBoth = view(drillPatch(afterOrg, jobD, "软件工程"));

  const backsBoth = allDrillBacks(afterBoth, host, history);
  assert.equal(backsBoth.length, 2);
  // Return job first, then org.
  const afterJobBack = view({
    group_by: backsBoth[1]!.patch.group_by,
    filters: backsBoth[1]!.patch.filters,
  });
  history = pruneDrillHistory(history, afterJobBack);
  assert.equal(history.length, 1);
  const backOrg = allDrillBacks(afterJobBack, host, history);
  assert.equal(backOrg.length, 1);
  assert.deepEqual(backOrg[0]!.patch, {
    group_by: ["organization_name", "job_family_name"],
    filters: [{ column: "organization_name", op: "in", values: ["A", "B"] }],
  });
  assert.deepEqual(
    pruneDrillHistory(
      history,
      view({ group_by: backOrg[0]!.patch.group_by, filters: backOrg[0]!.patch.filters }),
    ),
    [],
  );
  // Also verify drillBackFromHistory directly on single entry.
  assert.deepEqual(drillBackFromHistory(afterJobBack, host, history[0]!)?.patch, backOrg[0]!.patch);

  // 2. Stateless fallback with reversed column order [部门集, 大区] -> drill 部门集 -> [一级部门, 大区] returns 部门集 (deepest level).
  const reversedDrilled = view({
    group_by: ["org_l1", "region_name"],
    filters: [
      { column: "organization_name", op: "eq", value: "A" },
      { column: "dept_set", op: "eq", value: "核心群" },
    ],
  });
  const statelessBacks = allDrillBacks(reversedDrilled, host);
  assert.deepEqual(statelessBacks, [
    {
      value: "核心群",
      level: "一级部门",
      parent: "部门集",
      patch: {
        group_by: ["dept_set", "region_name"],
        filters: [{ column: "organization_name", op: "eq", value: "A" }],
      },
    },
  ]);

  // 3. Pre-existing `dept_set is_null` when skipping from `region_name` to `org_l1` returns to `region_name` and preserves `dept_set is_null`.
  const dirSkip: KernelOrgDirectoryView = {
    organizations: ["A"],
    departments: [
      {
        department_id: "org_a",
        department_name: "A",
        department_id_path: "/org_a/",
        organization: "A",
        parent_id: null,
        tier_key: "organization",
        represents_org: "A",
      },
      {
        department_id: "region_a",
        department_name: "华东",
        department_id_path: "/org_a/region_a/",
        organization: "A",
        parent_id: "org_a",
        tier_key: "region",
      },
      {
        department_id: "dept_jia",
        department_name: "甲部门",
        department_id_path: "/org_a/region_a/dept_jia/",
        organization: "A",
        parent_id: "region_a",
        tier_key: "org_l1",
      },
    ],
  };
  const preNull = view({
    group_by: ["region_name"],
    filters: [{ column: "dept_set", op: "is_null" }],
  });
  const regionDrill = orgDrill(preNull, host)!;
  const hostWithDir = { ...host, orgDirectory: dirSkip };
  const skipHistory = recordDrillHistory([], preNull, regionDrill, "华东", hostWithDir);
  const afterSkip = view(drillPatch(preNull, regionDrill, "华东", dirSkip));
  assert.deepEqual(afterSkip.view_spec.group_by, ["org_l1"]);
  assert.deepEqual(afterSkip.view_spec.filters, [
    { column: "dept_set", op: "is_null" },
    { column: "region_name", op: "eq", value: "华东" },
  ]);
  const skipBack = allDrillBacks(afterSkip, host, skipHistory);
  assert.deepEqual(skipBack, [
    {
      value: "华东",
      level: "一级部门",
      parent: "大区",
      patch: {
        group_by: ["region_name"],
        filters: [{ column: "dept_set", op: "is_null" }],
      },
    },
  ]);
});

test("通用布尔层级下钻与返回：is_lead (boolean) → job_title 生成布尔 eq 筛选并显示中文标签", () => {
  const boolDims: CrystalDimensionOption[] = [
    { key: "is_lead", title: "是否管理者", scalar: "boolean", groupable: true },
    dim("job_title", "职位名称"),
  ];
  const hierarchies: CardHierarchy[] = [
    { id: "lead_job", title: "管理岗体系", levels: ["is_lead", "job_title"] },
  ];
  const host = { edit, hierarchies, dimensions: boolDims };
  const byLead = view({ group_by: ["is_lead"] });
  const drill = orgDrill(byLead, host)!;
  assert.deepEqual(drill, {
    column: "is_lead",
    next: { key: "job_title", title: "职位名称" },
  });

  const downTrue = drillPatch(byLead, drill, true);
  assert.deepEqual(downTrue, {
    group_by: ["job_title"],
    filters: [{ column: "is_lead", op: "eq", value: true }],
  });
  const backTrue = orgDrillBack(view(downTrue), host);
  assert.deepEqual(backTrue, {
    value: "是",
    level: "职位名称",
    parent: "是否管理者",
    patch: { group_by: ["is_lead"], filters: [] },
  });

  const downFalse = drillPatch(byLead, drill, false);
  assert.deepEqual(downFalse, {
    group_by: ["job_title"],
    filters: [{ column: "is_lead", op: "eq", value: false }],
  });
  assert.equal(orgDrillBack(view(downFalse), host)?.value, "否");
});

test("指标名先看改名后的列，再取目录与卡片里的名称，都没有才是编号", () => {
  const renamed = { ...leavers, measures: [{ ...leavers.measures[0]!, title: "上年离职人数" }] };
  const payload = card({
    reading: cardOf(
      use("hc", "hc", headcount, { key: "hc" }),
      use("last", "leavers", renamed, { key: "last", title: "离职人数" }),
    ),
  });
  const catalog = [{ id: "hc", title: "期末在职人数" }];
  assert.equal(metricTitle({ unit_id: "hc" }, payload, catalog), "期末在职人数");
  assert.equal(metricTitle({ unit_id: "hc" }, payload), "在职人数");
  assert.equal(metricTitle({ unit_id: "leavers", as: "last" }, payload), "上年离职人数");
  assert.equal(metricTitle({ unit_id: "leavers" }, payload), "离职人数");
  assert.equal(metricTitle({ unit_id: "rate" }, payload), "rate");
});

test("组织范围标签：未限定、单个组织或部门写名称，其余报数，多层子句写成交集", () => {
  assert.equal(orgScopeLabel(undefined), "全部可见组织");
  assert.equal(orgScopeLabel([]), "全部可见组织");
  assert.equal(orgScopeLabel([{ kind: "scoped" }]), "空范围");
  assert.equal(orgScopeLabel([{ kind: "scoped", organizations: ["Org A"] }]), "Org A");
  assert.equal(
    orgScopeLabel([{ kind: "scoped", organizations: ["Org A", "Org B"] }]),
    "已选 2 个组织范围",
  );
  assert.equal(orgScopeLabel([{ kind: "scoped", department_ids: ["d1"] }]), "已选 1 个组织范围");
  const departments = { d1: "研发部" };
  const label = (department_ids: string[], organizations?: string[]) =>
    orgScopeLabel([{ kind: "scoped", organizations, department_ids }], departments);
  assert.equal(label(["d1"]), "研发部");
  assert.equal(label(["d9"]), "已选 1 个组织范围");
  assert.equal(label(["d1", "d9"]), "已选 2 个组织范围");
  assert.equal(label(["d1"], ["Org A"]), "已选 2 个组织范围");
  assert.equal(
    orgScopeLabel([{ kind: "scoped", organizations: ["Org A"], department_ids: ["d1"] }]),
    "已选 2 个组织范围",
  );
  // A tile's own scope under a board viewport: every clause must hold.
  assert.equal(
    orgScopeLabel(
      [
        { kind: "scoped", department_ids: ["d1"] },
        { kind: "scoped", organizations: ["Org A", "Org B"] },
      ],
      departments,
    ),
    "研发部 ∩ 已选 2 个组织范围",
  );
});

test("筛选方式随列类型而定：有序列多出范围，严格匿名只留“只看”", () => {
  const labels = (scalar: ScalarType, membershipOnly = false, ordered_values?: readonly string[]) =>
    filterModes({ scalar, ordered_values }, membershipOnly).map((m) => `${m.mode}:${m.label}`);
  assert.deepEqual(labels("string"), [
    "include:只看",
    "exclude:排除",
    "is_null:为空",
    "is_not_null:非空",
  ]);
  assert.deepEqual(labels("boolean"), labels("string"));
  assert.deepEqual(labels("number"), [
    "include:只看",
    "exclude:排除",
    "gt:大于",
    "gte:大于等于",
    "lt:小于",
    "lte:小于等于",
    "is_null:为空",
    "is_not_null:非空",
  ]);
  assert.deepEqual(labels("date").slice(2, 6), ["gt:晚于", "gte:不早于", "lt:早于", "lte:不晚于"]);
  assert.deepEqual(labels("timestamp"), labels("date"));
  // Declared values are an order too: a text column that has them takes a range, as MCP does.
  const declared = ["初级", "中级", "高级"];
  assert.deepEqual(labels("string", false, declared), [
    "include:只看",
    "exclude:排除",
    "gt:高于",
    "gte:不低于",
    "lt:低于",
    "lte:不高于",
    "is_null:为空",
    "is_not_null:非空",
  ]);
  assert.deepEqual(labels("string", false, []), labels("string"));
  assert.deepEqual(labels("string", true, declared), ["include:只看"]);
  for (const scalar of ["string", "number", "date"] as const)
    assert.deepEqual(labels(scalar, true), ["include:只看"]);
});

test("编辑结果折回筛选：成员按取值个数落在 eq/in 与 neq/not_in，范围只收一个非布尔边界", () => {
  assert.deepEqual(buildFilter("c", "include", ["a"]), { column: "c", op: "eq", value: "a" });
  assert.deepEqual(buildFilter("c", "include", ["a", "b"]), {
    column: "c",
    op: "in",
    values: ["a", "b"],
  });
  assert.deepEqual(buildFilter("c", "exclude", [true]), { column: "c", op: "neq", value: true });
  assert.deepEqual(buildFilter("c", "exclude", [1, 2]), {
    column: "c",
    op: "not_in",
    values: [1, 2],
  });
  assert.equal(buildFilter("c", "include", []), undefined);
  assert.deepEqual(buildFilter("c", "gte", [3]), { column: "c", op: "gte", value: 3 });
  assert.deepEqual(buildFilter("c", "lt", ["2026-01-01"]), {
    column: "c",
    op: "lt",
    value: "2026-01-01",
  });
  assert.equal(buildFilter("c", "gt", []), undefined);
  assert.equal(buildFilter("c", "gt", [1, 2]), undefined);
  assert.equal(buildFilter("c", "gt", [true]), undefined);
  assert.deepEqual(buildFilter("c", "is_null", []), { column: "c", op: "is_null" });
  assert.deepEqual(buildFilter("c", "is_not_null", ["ignored"]), {
    column: "c",
    op: "is_not_null",
  });
});

test("已有筛选读回编辑状态，再折回时与原筛选一致", () => {
  const filters: ViewFilter[] = [
    { column: "c", op: "eq", value: "a" },
    { column: "c", op: "in", values: ["a", "b"] },
    { column: "c", op: "neq", value: 1 },
    { column: "c", op: "not_in", values: [1, 2] },
    { column: "c", op: "gte", value: 3 },
    { column: "c", op: "is_null" },
  ];
  assert.deepEqual(filters.map(filterMode), [
    "include",
    "include",
    "exclude",
    "exclude",
    "gte",
    "is_null",
  ]);
  assert.deepEqual(filters.map(filterValues), [["a"], ["a", "b"], [1], [1, 2], [3], []]);
  for (const filter of filters)
    assert.deepEqual(buildFilter("c", filterMode(filter), filterValues(filter)), filter);
});

test("筛选胶囊文案：成员筛选直述取值，布尔与空值用中文", () => {
  assert.equal(describeFilter({ column: "c", op: "eq", value: "上海" }, "城市"), "城市：上海");
  assert.equal(
    describeFilter({ column: "c", op: "in", values: ["上海", "北京"] }, "城市"),
    "城市：上海、北京",
  );
  assert.equal(describeFilter({ column: "c", op: "eq", value: true }, "管理者"), "管理者：是");
  assert.equal(
    describeFilter({ column: "c", op: "neq", value: false }, "管理者"),
    "管理者 排除 否",
  );
  assert.equal(
    describeFilter({ column: "c", op: "not_in", values: ["上海", "北京"] }, "城市"),
    "城市 排除 上海、北京",
  );
  assert.match(describeFilter({ column: "c", op: "gte", value: 3 }, "司龄"), /司龄.*3/);
  assert.match(describeFilter({ column: "c", op: "is_null" }, "司龄"), /司龄/);
});

test("取值按列类型解析：日期保持字符串，非法输入不产生筛选值", () => {
  assert.equal(parseFilterValue("string", " 上海 "), "上海");
  assert.equal(parseFilterValue("string", "  "), undefined);
  assert.equal(parseFilterValue("boolean", "是"), true);
  assert.equal(parseFilterValue("boolean", "false"), false);
  assert.equal(parseFilterValue("boolean", "也许"), undefined);

  assert.equal(parseFilterValue("number", " 12.5 "), 12.5);
  assert.equal(parseFilterValue("number", "abc"), undefined);
  assert.equal(parseFilterValue("number", ""), undefined);

  assert.equal(parseFilterValue("date", "2026-10-01"), "2026-10-01");
  assert.equal(parseFilterValue("date", "2026-02-31"), undefined);
  assert.equal(parseFilterValue("date", "2026-10"), undefined);
  assert.equal(parseFilterValue("date", "20261001"), undefined);
  assert.equal(parseFilterValue("date", "2026-10-01 08:00:00"), undefined);

  assert.equal(parseFilterValue("timestamp", "2026-10-01"), "2026-10-01");
  assert.equal(parseFilterValue("timestamp", "2026-10-01T08:30"), "2026-10-01 08:30:00");
  assert.equal(parseFilterValue("timestamp", "2026-10-01 08:30:15"), "2026-10-01 08:30:15");
  assert.equal(parseFilterValue("timestamp", "2026-10-01 25:00:00"), undefined);
  assert.equal(parseFilterValue("timestamp", "昨天"), undefined);
});

test("列表输入接受中英文逗号与顿号并去重，任一项非法则整体无效", () => {
  assert.deepEqual(parseFilterValues("date", "2026-10-01， 2026-10-02,2026-10-01"), [
    "2026-10-01",
    "2026-10-02",
  ]);
  assert.deepEqual(parseFilterValues("string", "上海、北京"), ["上海", "北京"]);
  assert.equal(parseFilterValues("number", "1, 2,"), undefined);
  assert.equal(parseFilterValues("date", "2026-10-01, 明天"), undefined);
});

test("排序与前 N 项只对分组行有意义；数量不超过结果的行数上限", () => {
  assert.equal(sortable(card()), true);
  const single = card({ rows: card().rows.slice(0, 1) });
  assert.equal(sortable(single), false);
  // A limit or a sort already on the view stays editable even when one row is left.
  assert.equal(sortable({ ...single, view_spec: { ...single.view_spec, limit: 1 } }), true);
  assert.equal(
    sortable({
      ...single,
      view_spec: { ...single.view_spec, sort: [{ column: "hc", direction: "desc" }] },
    }),
    true,
  );
  assert.equal(sortable(card({ columns: card().columns.slice(1) })), false);

  assert.equal(parseLimit(""), null);
  assert.equal(parseLimit("  "), null);
  assert.equal(parseLimit(" 10 "), 10);
  assert.equal(parseLimit("10000"), 10_000);
  for (const text of ["0", "10001", "1.5", "-3", "十"]) assert.equal(parseLimit(text), undefined);
});

test("不同路径到达同一去重 run_id 时，各自 CardVisit 保持独立下钻路径且互不覆盖", () => {
  const host = { edit, orgHierarchy: hierarchy, dimensions: tiers };
  const eqFilter: ViewFilter[] = [{ column: "org", op: "eq", value: "A" }];
  const inFilter: ViewFilter[] = [{ column: "org", op: "in", values: ["A", "B"] }];

  const baseEq = { ...view({ group_by: ["org"], filters: eqFilter }), run_id: "run_a0" };
  const baseIn = { ...view({ group_by: ["org"], filters: inFilter }), run_id: "run_b0" };

  const drillA = orgDrill(baseEq, host)!;
  const histA = recordDrillHistory([], baseEq, drillA, "A", host);

  const drillB = orgDrill(baseIn, host)!;
  const patchB = drillPatch(baseIn, drillB, "A");
  const histB = recordDrillHistory([], baseIn, drillB, "A", host);

  // Server content-deduplication returns the exact same run_id and identical payload shape.
  const dedupPayload = {
    ...view({ group_by: patchB.group_by, filters: patchB.filters }),
    run_id: "run_shared_R",
  };
  const visitA = cardVisit(dedupPayload, pruneDrillHistory(histA, dedupPayload));
  const visitB = cardVisit(dedupPayload, pruneDrillHistory(histB, dedupPayload));
  const visitC = cardVisit(dedupPayload);

  assert.deepEqual(visitA.drillPath[0]?.previousColumnFilters, eqFilter);
  assert.deepEqual(visitB.drillPath[0]?.previousColumnFilters, inFilter);
  assert.deepEqual(visitC.drillPath, []);
});
