import type { PackageFiles } from "../src/package_schema.ts";

const group = { id: "staff", title: "人员", description: "人员统计" };
export const calendar = {
  id: "calendar",
  title: "日历",
  kind: "calendar",
  anchor_dataset: "employees",
};
export const manifest = {
  schema_version: 2,
  id: "example",
  title: "示例",
  org_scope: { primary: { dimension: "region", title: "区域" } },
  time_sources: [calendar],
  domains: [{ ...group, time_source: calendar.id }],
  dimension_groups: [group],
};
const dimension = (id: string, title: string) => ({
  id,
  column: id,
  title,
  description: title,
  dimension_group: group.id,
  type: "string",
});
export const dataset = {
  id: calendar.anchor_dataset,
  title: "员工",
  description: "月度员工",
  parquet: "employees.parquet",
  time_source: calendar.id,
  observation_scope: "员工",
  time_columns: { period_month: "month" },
  dimensions: [
    dimension("region", "区域"),
    dimension("city", "城市"),
    {
      ...dimension("grade", "职级"),
      type: "number",
      numeric_filterable: true,
      value_order: [3, 2, 1],
    },
    { id: "employee_id", column: "employee_id", type: "string", internal: true },
  ],
  hierarchies: [{ id: "geography", levels: ["region", "city"] }],
  record_set: {
    id: "employees",
    title: "员工",
    description: "员工记录",
    record_key: "employee_id",
    entity_key: "employee_id",
    fields: [{ member: "employee_id" }],
    default_order: [{ member: "employee_id", direction: "asc" }],
  },
};
export const measure = {
  id: "count",
  title: "人数",
  description: "员工人数",
  domain: group.id,
  format: "integer",
  time_contract: { window: "selected", aggregation: "sum" },
};
export const count = {
  ...measure,
  dataset: dataset.id,
  agg: { op: "count" },
  capabilities: { percent_of_total: true },
  drilldown: { record_set: "employees" },
};
export const files = {
  manifest,
  datasets: [dataset],
  metrics: [count],
  policies: { row_level: { default_mapping: { org_scope: "region" } }, sensitive_domains: [] },
} satisfies PackageFiles;
