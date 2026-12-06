import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import { assembleSemanticPackage, type WhereClause } from "@pa/semantic";
import { createDuckDbEngine } from "../src/engine/snapshot_manager.ts";

const domain = "sample",
  dataset = "sample",
  time_contract = { aggregation: "sum", window: "selected" };
const base = { domain, title: "Measure", description: "Example", format: "decimal", time_contract };
const metric = (id: string, agg: unknown, extra: Record<string, unknown> = {}) => ({
  ...base,
  id,
  dataset,
  agg,
  ...extra,
});
const dimension = (id: string, type = "string", extra: Record<string, unknown> = {}) => ({
  id,
  column: id,
  type,
  title: id,
  description: id,
  dimension_group: "group",
  ...extra,
});
const condition: WhereClause = {
  and: [
    { column: "weight", op: "is_not_null" },
    { column: "weight", op: "between", value: [1, 3] },
    {
      or: [
        { column: "weight", op: "gt", value: 1 },
        { column: "weight", op: "one_of", value: [1] },
      ],
    },
    { column: "weight", op: "gte", value: 1 },
    { column: "weight", op: "lte", value: 3 },
    { column: "weight", op: "lt", value: 4 },
    { column: "weight", op: "none_of", value: [9] },
    { column: "weight", op: "gt_col", other_column: "low" },
    { column: "weight", op: "gte_col", other_column: "low" },
    { column: "weight", op: "lt_col", other_column: "high" },
    { column: "weight", op: "lte_col", other_column: "high" },
    { column: "stamp", op: "lte_month_end_col", other_column: "month_date" },
  ],
};
export function sampleCatalog() {
  return assembleSemanticPackage({
    manifest: {
      schema_version: 2,
      id: "sample",
      title: "Sample",
      org_scope: {
        primary: { dimension: "org", title: "Unit" },
        department_tree: {
          id_dimension: "unit",
          label_dimension: "label",
          path_column: "path",
        },
      },
      time_sources: [
        {
          id: "calendar",
          kind: "calendar",
          title: "Calendar",
          primary: true,
          anchor_dataset: dataset,
        },
      ],
      domains: [{ id: domain, title: "Sample", description: "Sample", time_source: "calendar" }],
      dimension_groups: [{ id: "group", title: "Group", description: "Group" }],
    },
    datasets: [
      {
        id: dataset,
        title: "Sample",
        description: "Sample",
        parquet: "sample.parquet",
        time_source: "calendar",
        time_columns: { period_month: "month_date" },
        observation_scope: "Sample",
        dimensions: [
          dimension("org", "string", { user_note: true }),
          dimension("unit", "string", { entity_label: "label" }),
          dimension("label", "string", { user_note: false }),
          dimension("band", "string", { value_order: ["z", "a"] }),
          dimension("weight", "number", { numeric_filterable: true }),
          dimension("segment", "number"),
          { id: "record_id", column: "record_id", type: "number", internal: true },
        ],
        record_set: {
          id: "samples",
          title: "Sample records",
          description: "Fixture records",
          record_key: "record_id",
          entity_key: "record_id",
          fields: [{ member: "record_id", title: "ID" }, { member: "org" }],
          default_order: [{ member: "record_id", direction: "asc" }],
        },
        hierarchies: [{ id: "units", levels: ["org", "band"] }],
      },
    ],
    metrics: [
      metric(
        "n",
        { op: "count" },
        { capabilities: { percent_of_total: true }, drilldown: { record_set: "samples" } },
      ),
      metric("valid", { op: "count", where: condition }),
      metric("units", { op: "count_distinct", column: "unit" }),
      metric(
        "mean_monthly_units",
        { op: "count_distinct", column: "unit" },
        { time_contract: { window: "selected", aggregation: "average" } },
      ),
      metric("total", { op: "sum", column: "weight" }),
      metric("average", { op: "avg", column: "weight" }),
      metric("minimum", { op: "min", column: "weight" }),
      metric("maximum", { op: "max", column: "weight" }),
      metric("no_rows", { op: "count", where: { column: "weight", op: "lt", value: -1 } }),
      metric("missing", {
        op: "sum",
        column: "weight",
        where: { column: "weight", op: "lt", value: -1 },
      }),
      ...["no_rows", "missing", "n"].map((availability) => ({
        ...base,
        id: `guard_${availability}`,
        formula: {
          op: "availability_guard",
          availability: { metric: availability },
          value: {
            op: "mul",
            left: { metric: "n" },
            right: { op: "add", left: { metric: "total" }, right: { metric: "units" } },
          },
        },
      })),
      metric("private_support", { op: "count" }, { sensitivity: "restricted" }),
      metric(
        "masked",
        { op: "count" },
        { guards: [{ kind: "minimum_support", support_metric: "private_support", threshold: 2 }] },
      ),
      metric(
        "guarded_null",
        { op: "sum", column: "weight", where: { column: "weight", op: "one_of", value: [0] } },
        { guards: [{ kind: "minimum_support", support_metric: "private_support", threshold: 2 }] },
      ),
      { ...base, id: "nested", formula: { metric: "masked" } },
      metric(
        "ytd_mean",
        { op: "period_average", value: { op: "sum", column: "weight" } },
        { time_contract: { window: "ytd", aggregation: "average" } },
      ),
    ],
    policies: {
      row_level: { default_mapping: { org_scope: "org" } },
      sensitive_domains: [
        { id: "restricted_detail", title: "Record details" },
        { id: "restricted_metrics", title: "Restricted", allowed_roles: ["analyst"] },
      ],
    },
  });
}
export async function withSample<T>(
  fn: (e: Awaited<ReturnType<typeof createDuckDbEngine>>, dir: string) => Promise<T>,
  large: boolean | number = false,
) {
  const dir = await mkdtemp(join(tmpdir(), "pa-query-"));
  try {
    const version = join(dir, "v1");
    await mkdir(version);
    await symlink("v1", join(dir, "current"));
    await writeFile(
      join(version, "manifest.json"),
      JSON.stringify({
        schema_version: 2,
        version: "v1",
        content_fingerprint: "first",
        as_of_month: "2025-02",
        files: { "sample.parquet": {} },
      }),
    );
    const instance = await DuckDBInstance.create(":memory:");
    try {
      const conn = await instance.connect();
      try {
        const small = `VALUES
          ('org','u10','old','z',1,'/p/u10/',DATE '2025-01-01',1),
          ('org','u10','new','z',2,'/p/u10/',DATE '2025-02-01',2),
          ('org','u100','other','a',3,'/p/u100/',DATE '2025-02-01',3),
          ('org','x','other',NULL,4,'/q/x/',DATE '2025-02-01',4),
          ('=1+1','y','"quoted",','z',0,'/q/y/',DATE '2025-02-01',5)`;
        const rows = large
          ? `SELECT 'org','u','label','z',1,'/p/u/',DATE '2025-02-01',i FROM range(${large === true ? 50_001 : large}) r(i)`
          : small;
        await conn.run(
          `COPY (SELECT *, to_json([split_part(path, '/', 2), label])::VARCHAR AS labels, segment AS record_id,0 AS low,4 AS high,month_date+10 AS stamp FROM (${rows}) t(org,unit,label,band,weight,path,month_date,segment)) TO $1 (FORMAT PARQUET)`,
          [join(version, "sample.parquet")],
        );
      } finally {
        conn.closeSync();
      }
    } finally {
      instance.closeSync();
    }
    const engine = await createDuckDbEngine({
      catalog: sampleCatalog(),
      dataDir: dir,
      cacheSize: 1,
    });
    try {
      return await fn(engine, dir);
    } finally {
      await engine.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
