import { expect, test } from "bun:test";
import type { QueryResult } from "@pa/semantic";
import { compileView } from "../src/compiler/index.ts";
import { ScopeBadge } from "../src/components/ScopeBadge.tsx";
import { renderHtml } from "./_dom.ts";

const sampleResult: QueryResult = {
  columns: [
    { key: "dept", title: "部门", role: "dimension" },
    {
      key: "attrition_rate",
      metric: "attrition_rate",
      title: "主动离职率",
      role: "measure",
      format: "percent",
      value_basis: "ytd",
      period: { from: "2026-01", to: "2026-05" },
      formula_summary: "主动离职人数 / 年初至今平均在职人数",
      minimum_support: 5,
    },
  ],
  rows: [{ dept: "研发", attrition_rate: 0.042, bucket_idx: 0 }],
  summary_rows: [],
  metadata: {
    as_of_month: "2026-05",
    observation_scopes: ["在职含试用期"],
    org_scope_summary: { kind: "all" },
    suppressed_count: 2,
    duration_ms: 12,
    snapshot_fingerprint: "demo",
    time_context: {},
    selection_scope: { anchor_bucket: 0 },
    buckets: [{ from: "2026-05", to: "2026-05", kind: "primary" }],
  },
};

test("ScopeBadge 在浮层中展示公式口径和最小样本保护阈值", async () => {
  const html = await renderHtml(
    <ScopeBadge compiled={compileView(sampleResult, { type: "table" })} />,
  );
  expect(html).toContain("数据范围 · 2026-05 · 已保护 2 项");
  expect(html).toContain("隐私保护阈值");
  expect(html).toContain("主动离职率（少于 5 人时隐藏）");
  expect(html).toContain("公式口径：主动离职人数 / 年初至今平均在职人数");
  expect(html).toContain("最小样本保护：少于 5 人时不展示");
});
