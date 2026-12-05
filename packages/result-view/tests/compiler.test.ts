import { test } from "node:test";
import assert from "node:assert/strict";
import { ReadoutCard } from "@pa/result-view";
import type { QueryResult, ColumnMetadata } from "@pa/semantic";
import { Children, isValidElement, type ReactNode } from "react";
import { compilePresentation, drillCell, formatValue } from "../src/compiler.ts";
const metric: ColumnMetadata = {
  key: "size",
  metric: "count",
  title: "人数",
  role: "measure",
  format: "integer",
  drilldown_available: true,
};
const data: QueryResult = {
  columns: [
    { key: "dept", title: "部门", role: "dimension" },
    { key: "name", label_for: "dept", title: "名称", role: "dimension" },
    metric,
    { key: "rate", title: "占比", role: "measure", format: "percent" },
  ],
  rows: [
    { dept: 1, name: "一部", size: 3, rate: 0.6, bucket_idx: 0 },
    { dept: 2, name: "二部", size: 2, rate: 0.4, bucket_idx: 0 },
  ],
  summary_rows: [],
  metadata: {
    as_of_month: "2025-05",
    observation_scopes: ["people"],
    org_scope_summary: { kind: "all" },
    suppressed_count: 0,
    duration_ms: 1,
    snapshot_fingerprint: "demo",
    time_context: {},
    selection_scope: { anchor_bucket: 0 },
    buckets: [{ from: "2025-05", to: "2025-05", kind: "primary" }],
  },
};
test("formats ties, signed zero, ratios, currency and missing values", () => {
  assert.equal(formatValue(-1.25, { ...metric, format: "decimal", decimals: 1 }), "-1.3");
  assert.equal(formatValue(-0.004, { ...metric, format: "decimal", decimals: 2 }), "0.00");
  assert.equal(formatValue(0.1245, { ...metric, format: "percent", decimals: 1 }), "12.5%");
  assert.equal(
    formatValue(0.025, { ...metric, format: "percentage_point", decimals: 1 }),
    "2.5 pp",
  );
  assert.equal(formatValue(1250, { ...metric, format: "currency", decimals: 2 }), "¥1,250.00");
  assert.equal(formatValue(null, metric), "—");
  assert.equal(formatValue(0.145, { ...metric, format: "percent", decimals: 0 }), "15%");
  assert.equal(formatValue(1250.5, { ...metric, decimals: 2 }), "1,251");
});
test("KPI captions show the evaluated period of the displayed measure", () => {
  const bucket = data.metadata.buckets[0];
  const result: QueryResult = {
    ...data,
    columns: [
      { ...metric, periods: [{ ...bucket, evaluated: { from: "2025-01", to: bucket.to } }] },
    ],
    rows: [{ bucket_idx: 0, size: 3 }],
  };
  const model = compilePresentation(result, { type: "kpi" });
  assert.equal(model.type, "kpi");
  assert.ok(model.type === "kpi");
  const card = ReadoutCard({ model });
  const [section] = Children.toArray(card.props.children);
  assert.ok(isValidElement<{ children: ReactNode }>(section));
  const labels = Children.toArray(section.props.children).flatMap((child) =>
    isValidElement<{ children: ReactNode }>(child) && child.type === "small"
      ? [child.props.children]
      : [],
  );
  assert.deepEqual(labels, ["人数", "2025-01 至 2025-05"]);
});
test("compiles combo axes and retains exact metric and grouping coordinates", () => {
  const model = compilePresentation(data, {
    type: "bar",
    y: ["size"],
    y2: ["rate"],
    preferences: { series: { rate: { form: "line", color: "#3b6fdb" } } },
  });
  assert.equal(model.type, "bar");
  if (model.type !== "bar") return;
  assert.deepEqual(model.labels, ["一部", "二部"]);
  assert.equal(model.series[1].axis, 1);
  assert.equal(model.series[1].form, "line");
  assert.deepEqual(drillCell(data, data.rows[0], metric), {
    column: "size",
    metric: "count",
    bucket_idx: 0,
    cell_coordinates: { dept: 1 },
  });
  assert.equal(drillCell(data, { ...data.rows[0], size: null }, metric), undefined);
});
test("falls back for ambiguous coordinates and unusable shapes", () => {
  assert.equal(compilePresentation(data, { type: "kpi" }).type, "table");
  assert.equal(
    compilePresentation({ ...data, rows: [data.rows[0], data.rows[0]] }, { type: "bar" }).type,
    "table",
  );
  assert.equal(compilePresentation(data, { type: "line" }).type, "table");
});
test("pairs the last primary KPI with its corresponding comparison", () => {
  const result: QueryResult = {
    ...data,
    columns: [metric],
    metadata: {
      ...data.metadata,
      selection_scope: { anchor_bucket: 1 },
      buckets: ["primary", "primary", "comparison", "comparison"].map((kind, i) => ({
        from: "2025-01",
        to: "2025-01",
        kind: kind as "primary" | "comparison",
        observation: {
          status: "observed",
          occurrence: { id: `w${i}`, title: `期次 ${i}`, date: "2025-01-01" },
        },
      })),
    },
    rows: [1, 2, 3, 4].map((size, bucket_idx) => ({ size, bucket_idx })),
  };
  const m = compilePresentation(result, { type: "kpi" });
  assert.equal(m.type, "kpi");
  if (m.type === "kpi") {
    assert.equal(m.primary.size, 2);
    assert.equal(m.baseline?.size, 4);
  }
  assert.equal(compilePresentation(result, { type: "line" }).type, "line");
});
