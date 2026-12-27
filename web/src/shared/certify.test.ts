import { describe, expect, test } from "bun:test";
import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { MetricInspection } from "@pa/server/console-protocol";
import {
  type CheckDraft,
  type CheckFrame,
  attestedText,
  cardGroups,
  isUnitId,
  publishBlocker,
  readCheck,
  refusedChecks,
  suggestUnitId,
  typedValue,
} from "./certify";

const frame: CheckFrame = {
  measures: [
    { key: "headcount", title: "在职人数" },
    { key: "amount", title: "总额", value_unit: { symbol: "元", scale: "万" } },
    { key: "average", title: "人均费用", quantity: "rate", value_unit: { symbol: "元/人月" } },
    { key: "rate", title: "占比", value_unit: "percent" },
    { key: "legacy", title: "流失率", quantity: "rate" },
    { key: "multiple", title: "倍数", quantity: "rate", value_unit: "number" },
  ],
  supports_group_by: true,
  params: [{ name: "hire_year", type: "year", title: "入职年份", default: 2024 }],
  dimensions: [
    { key: "org_name", title: "组织", scalar: "string" },
    { key: "is_intern", title: "是否实习生", scalar: "boolean" },
    { key: "age", title: "年龄", scalar: "number" },
    { key: "level", title: "职级", scalar: "string" },
  ],
};
const draft: CheckDraft = {
  key: 1,
  column: "headcount",
  clock: "2026-11",
  params: { hire_year: "2024" },
  row: [],
  value: "2246",
};
const read = (patch: Partial<CheckDraft>) => readCheck({ ...draft, ...patch }, frame);

test("业务标识只接受可以长期使用的名字；建议沿用指标自己的名字，系统编号则改用原指标或主要数值", () => {
  for (const id of [
    "local",
    "local_",
    "local_x",
    "view_1234abcd",
    "local_1234abcd",
    "Headcount",
    "1_headcount",
    "在职人数",
    "",
  ])
    expect(isUnitId(id)).toBe(false);
  const metric = (primary_measure?: string, parent?: string) =>
    ({
      recipe: { primary_measure },
      ...(parent && { derived_from: { id: parent, version: "1", title: parent } }),
    }) as unknown as MetricInspection;
  for (const id of ["local", "local_", "local_x", "view_1234abcd"])
    expect(isUnitId(suggestUnitId(id, metric("local_count")))).toBe(true);
  expect(suggestUnitId("sales_headcount", metric())).toBe("sales_headcount_official");
  expect(suggestUnitId("local_26c8a81e", metric("headcount", "active_headcount"))).toBe(
    "active_headcount_custom",
  );
  expect(suggestUnitId("m_26c8a81e", metric("headcount", "active_headcount"))).toBe(
    "active_headcount_custom",
  );
  expect(suggestUnitId("m_26c8a81e", metric("headcount"))).toBe("headcount_custom");
  expect(suggestUnitId("m_26c8a81e", metric())).toBe("metric_custom");
});

test("录入保留尾零与安全整数，错误分隔符和超出精度的数据不能静默改写", () => {
  for (const [text, expect_, decimals] of [
    ["2246", 2246, 0],
    ["1,200", 1200, 0],
    ["1234567890123456", 1234567890123456, 0],
    ["−3.50", -3.5, 2],
    [".5", 0.5, 1],
  ] as const)
    expect(typedValue(text)).toEqual({ expect: expect_, decimals });
  for (const text of [
    "",
    " ",
    "abc",
    "1e3",
    "-",
    "%",
    "1.2.3",
    "1 2",
    "123,45",
    "9007199254740993",
    "1234567890123456.1",
    `0.${"1".repeat(13)}`,
  ])
    expect(typedValue(text)).toBeUndefined();
});

describe("核对项", () => {
  test("核对框使用来源单位，按基本单位保留来源精度", () => {
    for (const column of ["amount", "average"]) {
      expect(read({ column, value: "30,000.00", scale: "" })).toMatchObject({
        check: { expect: 30000, decimals: 2 },
      });
      expect(read({ column, value: "3.2%" }).ok).toBe(false);
    }
    expect(read({ column: "average", value: "3.2％" })).toEqual({
      ok: false,
      hint: "请按「元/人月」填写已核实的值，只填数字",
    });
    expect(read({ value: "3.20%" }).ok).toBe(false);
    expect(read({ column: "multiple", value: "0.8" })).toMatchObject({
      check: { expect: 0.8, decimals: 1 },
    });
    expect(read({ column: "multiple", value: "0.8%" }).ok).toBe(false);
    for (const column of ["rate", "legacy"]) {
      for (const value of ["3.20%", "3.20", "3.20 ％"])
        expect(read({ column, value })).toMatchObject({ check: { expect: 0.032, decimals: 4 } });
      expect(read({ column, value: "0.8" })).toMatchObject({
        check: { expect: 0.008, decimals: 3 },
      });
      expect(read({ column, value: "0,8%" }).ok).toBe(false);
    }
    for (const [value, scale, expect_, decimals] of [
      ["3.2", undefined, 32000, -3],
      ["3.20", "万", 32000, -2],
      ["3.2000", "万", 32000, "units"],
      ["1.02", "亿", 102000000, -6],
      ["10225.715218", "万", 102257152.18, 2],
    ] as const)
      expect(read({ column: "amount", value, scale })).toMatchObject({
        check: { expect: expect_, decimals },
      });
    expect(read({ value: "0", rounded: true })).toMatchObject({
      check: { expect: 0, decimals: "units" },
    });
    expect(attestedText({ expect: 32000, decimals: -3 }, frame.measures[1]!)).toEqual({
      text: "32,000",
      precision: "精确到 1,000 元",
    });
    expect(attestedText({ expect: 0.008, decimals: 4 }, frame.measures[3]!)).toEqual({
      text: "0.80%",
      precision: "精确到 2 位小数",
    });
  });

  test("整体数值不带行条件；指定分组时按这些列分组并锁定那一行", () => {
    expect(read({})).toEqual({
      ok: true,
      check: {
        clock: "2026-11",
        group_by: [],
        params: { hire_year: 2024 },
        column: "headcount",
        expect: 2246,
        decimals: 0,
      },
    });
    const row = [
      { column: "org_name", value: " Org A " },
      { column: "is_intern", value: "否" },
    ];
    expect(read({ row })).toMatchObject({
      check: {
        group_by: ["org_name", "is_intern"],
        row_where: { org_name: "Org A", is_intern: false },
      },
    });
    expect(read({ row: [{ column: "org_name", value: null }] })).toMatchObject({
      check: { row_where: { org_name: null } },
    });

    // The form identifies the whole row. Only the metric knows how to bind those keys.
    const withFixed: CheckFrame = { ...frame, fixed: ["org_name"] };
    expect(readCheck({ ...draft, row: [] }, withFixed)).toEqual({
      ok: false,
      hint: "请填写「组织」的取值",
    });
    expect(
      readCheck(
        {
          ...draft,
          row: [
            { column: "org_name", value: "Org A" },
            { column: "level", value: "P5" },
          ],
        },
        withFixed,
      ),
    ).toMatchObject({
      ok: true,
      check: {
        group_by: ["org_name", "level"],
        params: { hire_year: 2024 },
        row_where: { org_name: "Org A", level: "P5" },
      },
    });
  });

  test("自己填写的分组按那一列的类型核对：数字列是数字，文本列里的数字仍是文本", () => {
    const named = (column: string, value: CheckDraft["row"][number]["value"]) => {
      const result = read({ row: [{ column, value }] });
      return result.ok ? result.check.row_where?.[column] : result.hint;
    };
    for (const [text, value] of [
      ["22", 22],
      [" 22 ", 22],
      ["-3.5", -3.5],
      ["1,200", 1200],
      ["0", 0],
    ] as const)
      expect(named("age", text)).toBe(value);
    for (const text of ["22岁", "abc", "22%", "1e3"])
      expect(named("age", text)).toBe("「年龄」的取值只能填数字");
    expect(named("age", " ")).toBe("请填写「年龄」的取值");
    // A group taken from the card already has the value of its column.
    expect(named("age", 22)).toBe(22);
    expect(named("age", null)).toBeNull();
    expect(named("level", "22")).toBe("22");
    expect(named("is_intern", "是")).toBe(true);
    expect(named("elsewhere", "22")).toBe("22");
  });

  test("缺什么就说什么，时点只接受一个固定的时间", () => {
    const hint = (patch: Partial<CheckDraft>) => {
      const result = read(patch);
      return result.ok ? undefined : result.hint;
    };
    for (const clock of ["", "latest", "2026-01..2026-11", "去年"])
      expect(hint({ clock })).toBe("时点格式示例：2026-11、2026-Q4、2026");
    for (const clock of ["2026", "2026-Q4", " 2026-11-30 "])
      expect(hint({ clock })).toBeUndefined();
    expect(hint({ params: {} })).toBe("请输入入职年份");
    expect(hint({ row: [{ column: "org_name", value: " " }] })).toBe("请填写「组织」的取值");
    expect(hint({ row: [{ column: "is_intern", value: "可能" }] })).toBe(
      "请填写「是否实习生」的取值",
    );
    expect(hint({ value: " " })).toBe("请填写已核实的值");
    expect(hint({ value: "abc" })).toBe("已核实的值只能填数字");
    expect(hint({ column: "rate", value: "abc" })).toContain("3.2 或 3.2%");
  });

  test("当前卡片的分组各出现一次，被保护的分组不列出，整体卡片没有分组可选", () => {
    const row = (month: string, org: string | null, suppressed = false) => ({
      period_month: { value: month },
      org_name: { value: org, ...(suppressed && { suppressed }) },
      headcount: { value: 1 },
    });
    const columns = [
      { key: "period_month", role: "clock" },
      { key: "org_name", role: "dimension" },
      { key: "headcount", role: "measure" },
    ] as unknown as CrystalBoxPayload["columns"];
    const rows = [
      row("2026-10", "Org A"),
      row("2026-11", "Org A"),
      row("2026-11", null),
      row("2026-11", null, true),
    ] as CrystalBoxPayload["rows"];
    expect(cardGroups({ columns, rows })).toEqual([
      { label: "Org A", row: [{ column: "org_name", value: "Org A" }] },
      { label: "未分类", row: [{ column: "org_name", value: null }] },
    ]);
    expect(cardGroups({ columns: columns.toSpliced(1, 1), rows })).toEqual([]);
  });

  test("被拒绝的核对项按提交次序找回", () => {
    expect(
      refusedChecks([{ node_id: "checks.1" }, { node_id: "checks" }, { node_id: "" }]),
    ).toEqual([1]);
  });
});

test("不能发布时说出第一件要做的事；不核对也可以发布", () => {
  const form = {
    title: "在职人数",
    id: "headcount",
    version: "1",
    checks: [],
    published: [{ id: "active_headcount", version: "1" }],
  };
  expect(publishBlocker(form)).toBeUndefined();
  expect(publishBlocker({ ...form, title: " " })).toBe("请填写名称");
  expect(publishBlocker({ ...form, id: "" })).toBe("请填写业务标识");
  expect(publishBlocker({ ...form, id: "上海" })).toBe("请修改业务标识");
  expect(publishBlocker({ ...form, version: "" })).toBe("请填写版本");
  expect(publishBlocker({ ...form, id: "active_headcount" })).toContain("已经有版本 1");
  expect(publishBlocker({ ...form, id: "active_headcount", version: "2" })).toBeUndefined();
  expect(publishBlocker({ ...form, checks: [read({})] })).toBeUndefined();
  expect(publishBlocker({ ...form, checks: [read({}), read({ value: "" })] })).toBe(
    "第 2 项核对：请填写已核实的值",
  );
});
