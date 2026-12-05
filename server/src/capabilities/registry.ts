import {
  datasetSchema,
  manifestSchema,
  semanticQuery,
  timeConstraints,
  valueBasis,
} from "@pa/semantic";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import type { Services } from "../core/services.ts";
import {
  describeError,
  listFilter,
  name,
  names,
  presentation,
  queryInput,
  reportCreate,
  reportPatch,
  revision,
  visibility,
} from "../core/contracts.ts";
import { exportSource, inspectInput } from "../core/query_service.ts";
import { feedbackInput } from "../core/governance_service.ts";
const member = z.object({ id: z.string(), title: z.string(), description: z.string() });
const dimensionFields = datasetSchema.shape.dimensions.unwrap().element.shape;
const dimension = member.extend({
  type: dimensionFields.type,
  dimension_group: z.string(),
  entity_label: dimensionFields.entity_label,
  value_order: dimensionFields.value_order,
  numeric_filterable: z.boolean(),
  user_note: dimensionFields.user_note,
  ai_context: dimensionFields.ai_context,
});
const measure = member.extend({
  domain: z.string(),
  format: z.enum(["integer", "decimal", "percent", "percentage_point", "currency"]),
  decimals: z.int(),
  value_basis: valueBasis,
  time_constraints: timeConstraints.optional(),
  capabilities: z.object({ percent_of_total: z.boolean().optional() }),
  drilldown_available: z.boolean(),
  incompatible_dimensions: z.array(z.object({ dimension: z.string(), reason: z.string() })),
  ai_context: z.string().optional(),
  sensitivity: z.enum(["restricted", "public"]),
});
const wave = z.object({ id: z.string(), date: z.string(), title: z.string() });
const timeContext = z.record(
  z.string(),
  z.object({
    actualThrough: z.string().nullable(),
    availableThrough: z.string().nullable(),
    occurrences: z.array(wave).optional(),
  }),
);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const row = z.record(z.string(), scalar);
const term = z.looseObject({
  id: z.string(),
  name: z.string(),
  definition: z.string(),
  aliases: names,
  members: names,
});
const report = z.looseObject({
  id: z.string(),
  name: z.string(),
  revision,
  query_ir: semanticQuery,
  presentation,
  visibility,
  is_official: z.boolean(),
  url: z.url(),
});
const manage = z.discriminatedUnion("action", [
  listFilter
    .partial()
    .strict()
    .extend({ action: z.literal("find") }),
  reportCreate.extend({ action: z.literal("save") }),
  reportPatch.extend({ action: z.literal("update"), report_id: name, if_revision: revision }),
]);
export function createCapabilities(s: Services, baseUrl: string) {
  function define<I extends z.ZodType, O extends z.ZodObject>(
    key: string,
    description: string,
    inputSchema: I,
    outputSchema: O,
    execute: (p: Principal, i: z.output<I>) => unknown,
  ) {
    return {
      description,
      inputSchema,
      outputSchema,
      async invoke(p: Principal, input: unknown) {
        const start = performance.now();
        let delegated = false;
        try {
          const parsed = inputSchema.parse(input);
          delegated = key === "run_query";
          const result = outputSchema.parse(await execute(p, parsed));
          if (!delegated) s.usage.log(p, key, "ok", performance.now() - start);
          return { ok: true as const, value: result };
        } catch (e) {
          if (!delegated) s.usage.log(p, key, "error", performance.now() - start);
          return { ok: false as const, error: describeError(e).error };
        }
      },
    };
  }
  return {
    search_catalog: define(
      "search_catalog",
      "检索可用指标、维度、业务术语和期间。",
      z.strictObject({ terms: names.optional() }),
      z.object({
        domains: z.array(manifestSchema.shape.domains.element),
        measures: z.array(measure),
        dimensions: z.array(dimension),
        terms: z.array(term),
        matched_terms: names,
        unmatched_terms: names,
        ambiguous_terms: z.array(z.object({ term: name, ids: names })),
        as_of_month: z.string(),
        time_context: timeContext,
        org_scope: manifestSchema.shape.org_scope,
      }),
      (p, i) => s.catalog.searchCatalog(p, i.terms),
    ),
    list_dimension_values: define(
      "list_dimension_values",
      "列出当前组织范围内的维度值或调研期次。",
      z.strictObject({ dimension: name, contains: z.string().optional() }),
      z.object({
        values: z.array(z.union([scalar, wave])),
        truncated: z.boolean(),
      }),
      (p, i) => s.catalog.listDimensionValues(p, i.dimension, i.contains),
    ),
    run_query: define(
      "run_query",
      "执行语义查询并返回数据、各列口径和控制台链接。",
      queryInput,
      z.object({
        run_id: z.uuid(),
        query: semanticQuery,
        presentation,
        result: z.object({
          columns: z.array(
            z.looseObject({
              key: z.string(),
              title: z.string(),
              role: z.enum(["time", "dimension", "measure"]),
            }),
          ),
          rows: z.array(row),
          summary_rows: z.array(row),
          metadata: z.looseObject({
            as_of_month: z.string(),
            time_context: timeContext,
            duration_ms: z.number(),
            suppressed_count: z.int(),
          }),
        }),
        explore_url: z.url(),
      }),
      (p, i) => s.query.runQuery(p, i.query, i.presentation, i.org_filter),
    ),
    inspect_records: define(
      "inspect_records",
      "按当前权限投影一个指标单元格的构成记录。",
      inspectInput,
      z.object({
        record_set_id: z.string(),
        title: z.string(),
        description: z.string(),
        fields: z.array(z.object({ member: z.string(), title: z.string() })),
        rows: z.array(row),
        total_matched: z.int(),
        offset: z.int(),
        limit: z.int(),
        has_more: z.boolean(),
        data_as_of: name,
      }),
      (p, i) => s.query.inspectRecords(p, i),
    ),
    export_csv: define(
      "export_csv",
      "生成查询结果的限时 CSV 下载链接。",
      exportSource,
      z.object({ download_url: z.url(), expires_at: z.iso.datetime() }),
      (p, i) => s.query.createExportTicket(p, i),
    ),
    manage_report: define(
      "manage_report",
      "查找、保存或按版本更新报告。",
      manage,
      z.object({ reports: z.array(report) }),
      (p, i) => {
        let rows: ReturnType<typeof s.reports.list>;
        if (i.action === "find") rows = s.reports.list(p, i);
        else if (i.action === "save") {
          const { action: _, ...data } = i;
          rows = [s.reports.create(p, data)];
        } else {
          const { action: _, report_id, if_revision, ...patch } = i;
          rows = [s.reports.update(p, report_id, patch, if_revision)];
        }
        return { reports: rows.map((r) => ({ ...r, url: `${baseUrl}/reports/${r.id}` })) };
      },
    ),
    submit_gap_feedback: define(
      "submit_gap_feedback",
      "记录目录无法满足的分析需求，请省略个人明细。",
      feedbackInput,
      z.object({ id: z.uuid(), topic_key: name, status: z.literal("open") }),
      (p, i) => s.feedback.submit(p, i),
    ),
  };
}
export type Capabilities = ReturnType<typeof createCapabilities>;
