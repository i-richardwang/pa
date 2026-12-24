import { expect, test } from "bun:test";
import { groupReleases, protectionRule, watermarkSpan } from "./governance_format";

test("历史发布按名称中的期次归组，当前发布排在组内首位，摘要不被当作日期", () => {
  expect(
    groupReleases(
      ["pkg_v4_2026_11_12ab34", "pkg_v3_2026_11_99ff00", "pkg_v3_2026_07_4276b1", "pkg_v1"],
      "pkg_v3_2026_11_99ff00",
    ),
  ).toEqual([
    {
      period: "2026年11月",
      vintages: ["pkg_v3_2026_11_99ff00", "pkg_v4_2026_11_12ab34"],
      current: true,
    },
    { period: "2026年7月", vintages: ["pkg_v3_2026_07_4276b1"], current: false },
    { period: null, vintages: ["pkg_v1"], current: false },
  ]);
  expect(groupReleases(["2026-12-09T0830"], "")[0]?.period).toBe("2026年12月9日");
  expect(groupReleases(["pkg_c20261199"], "")[0]?.period).toBeNull();
});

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
