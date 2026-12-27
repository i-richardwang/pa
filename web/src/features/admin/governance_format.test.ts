import { expect, test } from "bun:test";
import { protectionRule, watermarkSpan } from "./governance_format";

test("只描述超出标准规则的保护", () => {
  expect(protectionRule({ privacy_tier: "governed_business" })).toBeNull();
  expect(protectionRule({ privacy_tier: "governed_business", k_anonymity: 0 })).toBeNull();
  expect(protectionRule({ privacy_tier: "strict_anonymous", k_anonymity: 5 })).toBe(
    "强匿名，少于 5 人隐藏",
  );
});

test("各数据源截至同一天时只写一个时点，不一致时写最早到最晚", () => {
  expect(watermarkSpan({})).toBeUndefined();
  expect(watermarkSpan({ staff: "2026-11", leaves: "2026-11-30", year: "2026-Q4" })).toEqual({
    text: "2026年11月 – Q4",
    uneven: true,
  });
  expect(watermarkSpan({ leaves: "2026-11-30", staff: "2026-11" })).toEqual({
    text: "2026年11月",
    uneven: false,
  });
  expect(watermarkSpan({ survey: "2025-11", staff: "2026-11" })).toEqual({
    text: "2025年11月 – 2026年11月",
    uneven: true,
  });
});
