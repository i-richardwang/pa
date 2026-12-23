import { describe, expect, test } from "bun:test";
import { attributionOf, cardOf } from "../../../tests/agent_harness";
import { describeCell } from "./evidence_link";

describe("数字在卡片中的位置", () => {
  const card = cardOf("run_a", {
    overall_row: { headcount: { value: 2000 }, leave_rate: { value: null, suppressed: true } },
  });

  test("写出分组、列名与卡片上的数值", () => {
    expect(describeCell(card, { row_index: 0, col_key: "headcount" })).toBe(
      "Org A · 在职人数 = 1,200",
    );
    expect(describeCell(card, { row_index: 1, col_key: "leave_rate" })).toBe(
      "Org B · 离职率 = 5.0%",
    );
    expect(describeCell(card, { col_key: "headcount" })).toBe("整体 · 在职人数 = 2,000");
  });

  test("对比数字说明是哪一项，不冒充本期值；受保护的数值不外露", () => {
    expect(
      describeCell(card, { row_index: 0, col_key: "headcount", comparison: "pct_change" }),
    ).toBe("Org A · 在职人数 · 变化率");
    expect(describeCell(card, { col_key: "leave_rate" })).toBe("整体 · 离职率");
  });

  test("卡片里找不到的位置不作说明", () => {
    expect(describeCell(card, { row_index: 9, col_key: "headcount" })).toBeUndefined();
    expect(describeCell(card, { row_index: 0, col_key: "missing" })).toBeUndefined();
    expect(describeCell(attributionOf("attr_a", "run_a"), { col_key: "headcount" })).toBe(
      undefined,
    );
  });
});
