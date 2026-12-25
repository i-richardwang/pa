import assert from "node:assert/strict";
import { test } from "node:test";
import {
  activeGroupBy,
  type CrystalBoxPayload,
  type CrystalDimensionOption,
  describeFilter,
  type MetricUse,
  regroupable,
  type ScalarType,
  type ViewFilter,
} from "@pa/kernel/protocol";
import {
  buildFilter,
  columnTitle,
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

test("下钻只认真实的组织取值：空组织、受保护、空串与非文本取值都不可下钻", () => {
  assert.equal(drillUnit({ raw: "研发" }), "研发");
  // A unit may carry the very name the card gives to groups without one.
  assert.equal(drillUnit({ raw: "未分类" }), "未分类");
  for (const cell of [
    { raw: null },
    { raw: "" },
    { raw: null, suppressed: true },
    { raw: "研发", suppressed: true },
    { raw: 7 },
    { raw: true },
  ])
    assert.equal(drillUnit(cell), undefined, JSON.stringify(cell));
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
