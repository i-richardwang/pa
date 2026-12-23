import { expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import {
  assertionLabels,
  assertionOptions,
  checkedAssertions,
  failedChecks,
  isUnitId,
  liftOptions,
  parseLiftParamDrafts,
  publishBlocker,
  suggestUnitId,
} from "./crystallize";

const payload = {
  run_id: "run_1",
  view_spec: {
    id: "view_00000000",
    title: "在职人数",
    space: "personal",
    metrics: [{ unit_id: "active_headcount", version: "1.0.0" }],
  },
  trust_badge: "derived",
  unit_id: "active_headcount",
  unit_version: "1.0.0",
  title: "在职人数",
  clock: { kind: "latest" },
  columns: [
    { key: "period_month", title: "月份", scalar: "string", role: "clock", suppressible: false },
    { key: "org_name", title: "组织", scalar: "string", role: "dimension", suppressible: false },
    { key: "headcount", title: "人数", scalar: "number", role: "measure", suppressible: true },
  ],
  rows: [
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org A" },
      headcount: { value: null, suppressed: true },
    },
    {
      period_month: { value: "2026-11" },
      org_name: { value: "Org B" },
      headcount: { value: 42 },
    },
  ],
} as unknown as CrystalBoxPayload;

test("合成视图与外部非法标识都生成可用的业务标识", () => {
  for (const unit_id of ["view_deadbeef", "VIEW_DEADBEEF", "42/样例-ID"]) {
    const suggestion = suggestUnitId({ ...payload, unit_id });
    expect(isUnitId(suggestion)).toBe(true);
  }
  for (const id of ["view_1234abcd", "Headcount", "1_headcount", "在职人数", ""])
    expect(isUnitId(id)).toBe(false);
});

test("assertionOptions 跳过被隐藏单元格并以时点与维度定位行", () => {
  expect(assertionOptions(payload)[0]).toEqual({
    id: "headcount_baseline",
    description: "人数与发布时的取值一致",
    column: "headcount",
    row_where: { period_month: "2026-11", org_name: "Org B" },
    expect: 42,
  });
});

test("校验用例只写出彼此不同的部分：各行相同的月份与唯一的度量都省去", () => {
  const row = (org: string | null, headcount: number) => ({
    period_month: { value: "2026-11" },
    org_name: { value: org },
    headcount: { value: headcount },
  });
  const labels = (rows: unknown[]) => {
    const card = { ...payload, rows } as CrystalBoxPayload;
    return assertionLabels(card, assertionOptions(card));
  };
  expect(labels([row("Org A", 1), row(null, 2)])).toEqual(["Org A", "未分类"]);
  expect(labels([row("Org A", 1)])).toEqual(["人数"]);
  expect(labels([])).toEqual([]);
});

test("个人指标的建议标识沿用自己的名字；系统编号没有含义，改用原指标或主要数值", () => {
  expect(suggestUnitId(payload, "sales_headcount")).toBe("sales_headcount_official");
  const derived = { ...payload, diff: { base: { id: "active_headcount" } } } as CrystalBoxPayload;
  expect(suggestUnitId(derived, "m_26c8a81e")).toBe("active_headcount_custom");
  // Its result card carries the same number as the unit it shows.
  expect(suggestUnitId({ ...derived, unit_id: "m_26c8a81e" })).toBe("active_headcount_custom");
  expect(suggestUnitId({ ...payload, primary_measure: "headcount" }, "m_26c8a81e")).toBe(
    "headcount_custom",
  );
});

test("没有对上的数值按填写时的位置找回，说明实际算出多少，不露出断言标识", () => {
  const card = {
    ...payload,
    rows: ["Org A", "Org B", "Org C"].map((org, at) => ({
      period_month: { value: "2026-11" },
      org_name: { value: org },
      headcount: { value: at + 1 },
    })),
  } as unknown as CrystalBoxPayload;
  const cells = assertionOptions(card);
  const sent = checkedAssertions(card, cells, { 0: "1", 1: "20", 2: "30" });
  expect(sent.map(({ expect: value }) => value)).toEqual([1, 20, 30]);
  expect(
    failedChecks(cells, [
      { id: sent[0]!.id, passed: true, actual: 1, expected: 1 },
      { id: sent[1]!.id, passed: false, actual: 2, expected: 20 },
      { id: sent[2]!.id, passed: false, actual: undefined, expected: 30 },
    ]),
  ).toEqual({
    1: { expected: 20, found: "实际算出 2" },
    2: { expected: 30, found: "没有算出数值" },
  });
  expect(
    failedChecks(cells, [
      { id: sent[0]!.id, passed: false, expected: 1, detail: "row_where 命中 2 行" },
    ]),
  ).toEqual({ 0: { expected: 1, found: "对应的结果不止一行，无法核对" } });
  expect(failedChecks(cells)).toEqual({});
});

test("不能发布时说出第一件要做的事，都齐了才放行", () => {
  const form = {
    title: "在职人数",
    id: "headcount",
    version: "1",
    checked: { 0: "42" },
    lifts: parseLiftParamDrafts([]),
    published: [{ id: "active_headcount", version: "1" }],
  };
  expect(publishBlocker(form)).toBeUndefined();
  expect(publishBlocker({ ...form, title: " " })).toBe("请填写名称");
  expect(publishBlocker({ ...form, id: "" })).toBe("请填写标识");
  expect(publishBlocker({ ...form, id: "上海" })).toBe("请修改标识");
  expect(publishBlocker({ ...form, version: "" })).toBe("请填写版本");
  expect(publishBlocker({ ...form, id: "active_headcount" })).toContain("已经有版本 1");
  expect(publishBlocker({ ...form, id: "active_headcount", version: "2" })).toBeUndefined();
  expect(publishBlocker({ ...form, checked: {} })).toBe("请至少选一个校验用例");
  expect(publishBlocker({ ...form, checked: { 0: "abc" } })).toBe("校验用例的数值只能填数字");
  expect(publishBlocker({ ...form, checked: { 0: "" } })).toBe("校验用例的数值只能填数字");
  expect(publishBlocker({ ...form, lifts: { ok: false, error: "参数标识重复" } })).toBe(
    "参数标识重复",
  );
});

test("parseLiftParamDrafts 校验参数名、类型值转换与可选节点限定", () => {
  expect(parseLiftParamDrafts([])).toEqual({ ok: true, value: [] });
  expect(
    parseLiftParamDrafts([
      {
        key: "1",
        name: "target_city",
        type: "string",
        title: "目标城市",
        valueText: "上海",
        nodeIdsText: "filter_city, base",
      },
      {
        key: "2",
        name: "hire_year",
        type: "year",
        title: "入职年份",
        valueText: "2025",
        nodeIdsText: "",
      },
      {
        key: "3",
        name: "include_intern",
        type: "boolean",
        title: "包含实习生",
        valueText: "false",
        nodeIdsText: "",
      },
    ]),
  ).toEqual({
    ok: true,
    value: [
      {
        name: "target_city",
        type: "string",
        title: "目标城市",
        value: "上海",
        node_ids: ["filter_city", "base"],
      },
      { name: "hire_year", type: "year", title: "入职年份", value: 2025 },
      { name: "include_intern", type: "boolean", title: "包含实习生", value: false },
    ],
  });
  expect(
    parseLiftParamDrafts([
      {
        key: "1",
        name: "BadName",
        type: "string",
        title: "标题",
        valueText: "x",
        nodeIdsText: "",
      },
    ]).ok,
  ).toBe(false);
  expect(
    parseLiftParamDrafts([
      {
        key: "1",
        name: "hire_year",
        type: "year",
        title: "年份",
        valueText: "2025.5",
        nodeIdsText: "",
      },
    ]).ok,
  ).toBe(false);
  expect(
    parseLiftParamDrafts([
      {
        key: "1",
        name: "flag",
        type: "boolean",
        title: "开关",
        valueText: "yes",
        nodeIdsText: "",
      },
    ]).ok,
  ).toBe(false);
});

test("提参候选按节点去重并跳过列名、标题和参数引用", () => {
  const fields = liftOptions({
    ...payload,
    hybrid_unit: {
      ...payload.hybrid_unit,
      steps: [
        {
          id: "filter_1",
          label: "筛选 2026",
          op: "filter",
          from: "base",
          where: "city = '上海' or city = '上海'",
        },
        {
          id: "filter_2",
          op: "filter",
          from: "filter_1",
          where: "age >= 30 and p2 = param(level)",
        },
      ],
    },
  });
  expect(fields.map((f) => [f.nodeIdsText, f.valueText, f.type])).toEqual([
    ["filter_1", "上海", "string"],
    ["filter_2", "30", "number"],
  ]);
});
