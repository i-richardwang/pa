import { expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { assertionOptions, liftOptions, parseLiftParamDrafts, suggestUnitId } from "./crystallize";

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
    expect(suggestion).toMatch(/^[a-z][a-z0-9_]*$/);
    expect(suggestion).not.toMatch(/^view_[0-9a-f]{8}$/);
  }
});

test("assertionOptions 跳过被隐藏单元格并以时点与维度定位行", () => {
  expect(assertionOptions(payload)[0]).toEqual({
    id: "headcount_baseline",
    description: "人数与认证时的取值一致",
    column: "headcount",
    row_where: { period_month: "2026-11", org_name: "Org B" },
    expect: 42,
  });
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
