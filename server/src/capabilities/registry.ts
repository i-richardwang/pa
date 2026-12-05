import {
  queryInput,
  reportCreate,
  reportPatch,
  revision,
  visibility,
  catalogDimension as dimension,
  catalogMeasure as measure,
  stripVisualPreferences,
  queryRunResponseDto,
  name,
  names,
  presentationIntent,
  wave,
  timeContext,
  scalar,
  recordsPage,
  manifestSchema,
  semanticQuery,
  feedbackSubmitInputDto as feedbackInput,
} from "@pa/semantic";
import { z } from "zod";
import type { Principal } from "../engine/access_control.ts";
import type { Services } from "../core/services.ts";
import { describeError, listFilter } from "../core/contracts.ts";
import { exportSource, inspectInput } from "../core/query_service.ts";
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
  presentation: presentationIntent,
  visibility,
  is_official: z.boolean(),
  url: z.url(),
});
const manage = z.discriminatedUnion("action", [
  listFilter
    .partial()
    .strict()
    .extend({ action: z.literal("find") }),
  reportCreate.extend({ presentation: presentationIntent.optional(), action: z.literal("save") }),
  reportPatch.extend({
    presentation: presentationIntent.optional(),
    action: z.literal("update"),
    report_id: name,
    if_revision: revision,
  }),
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
        domains: z.array(manifestSchema.shape.domains.element.extend({ member_count: z.int() })),
        member_counts: z.object({ metrics: z.int(), dimensions: z.int(), terms: z.int() }),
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
      queryInput.extend({ presentation: presentationIntent.optional() }),
      queryRunResponseDto.extend({ presentation: presentationIntent }),
      async (p, i) => {
        const run = await s.query.runQuery(p, i.query, i.presentation, i.org_filter);
        return { ...run, presentation: stripVisualPreferences(run.presentation) };
      },
    ),
    inspect_records: define(
      "inspect_records",
      "按当前权限投影一个指标单元格的构成记录。",
      inspectInput,
      recordsPage,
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
        return {
          reports: rows.map((r) => ({
            ...r,
            presentation: stripVisualPreferences(r.presentation),
            url: `${baseUrl}/reports/${r.id}`,
          })),
        };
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
