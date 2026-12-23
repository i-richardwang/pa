import { describe, expect, test } from "bun:test";
import { ORTHOGONAL_DIMENSIONS_NOTE } from "@pa/kernel/protocol";
import { attributionOf, cardOf, comparedCardOf } from "../../../tests/agent_harness";
import { attributionSummary, comparisonSummary, describeCell } from "./evidence_link";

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

describe("对比卡片的静态摘要", () => {
  test("写明标题、两侧时期、变化与隐藏项数", () => {
    const summary = comparisonSummary(comparedCardOf("run_a"));
    expect(summary).toContain("**卡片 run_a**");
    expect(summary).toContain("2026年11月 对比 2026年10月 · 观察时点 2026年11月");
    expect(summary).toMatch(/- Org A · 在职人数：1,200（\+20.*1\.7%）/);
    expect(summary).toContain("1 项因保护规则隐藏");
  });

  test("变化过多时只列前几项并说明余下数量；没有对比则没有摘要", () => {
    const card = comparedCardOf("run_a");
    const [delta] = card.comparison!.deltas;
    const many = {
      ...card,
      comparison: { ...card.comparison!, deltas: Array.from({ length: 11 }, () => delta!) },
    };
    expect(comparisonSummary(many).match(/^- /gm)).toHaveLength(8);
    expect(comparisonSummary(many)).toContain("另有 3 项变化未列出");
    expect(comparisonSummary(cardOf("run_a"))).toBe("");
  });
});

test("归因的静态摘要：写明总量与差值、各维度的主要分组、受保护的维度与读法", () => {
  const summary = attributionSummary(attributionOf("attr_a", "run_a"));
  expect(summary.split("\n\n")).toEqual([
    "**卡片 run_a · 归因拆解**",
    "在职人数 1,980 → 2,000（+20） · 2026年11月 对比 2026年10月",
    "- 组织（严格加总守恒，贡献）：Org A +20；另有 3 个分组\n- 职级：受隐私保护，不可分解",
    ORTHOGONAL_DIMENSIONS_NOTE,
  ]);
});
