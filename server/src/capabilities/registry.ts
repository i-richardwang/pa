import {
  queryInput,
  reportCreate,
  revision,
  visibility,
  catalogDimension as dimension,
  catalogMeasure as measure,
  catalogOverviewMeasure,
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
import { capabilityTitles } from "../core/usage_service.ts";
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
const reportTarget = { report_id: name, if_revision: revision };
const reportSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("query"), query: semanticQuery }),
  z.strictObject({
    kind: z.literal("run"),
    run_id: name.describe("本人的查询运行 ID，复用该次运行的查询条件与呈现设置"),
  }),
]);
const reportAttributes = reportCreate.pick({ name: true, visibility: true, is_official: true });
const manage = z.strictObject({
  operation: z.discriminatedUnion("action", [
    reportAttributes.extend({
      action: z.literal("save"),
      source: reportSource,
      presentation: presentationIntent.optional(),
    }),
    reportAttributes.partial().extend({
      action: z.literal("update"),
      ...reportTarget,
      source: reportSource.optional(),
      presentation: presentationIntent.optional(),
    }),
    z.strictObject({ action: z.enum(["archive", "restore"]), ...reportTarget }),
  ]),
});
const reportList = z.object({ reports: z.array(report) });
const AGGREGATE_MODEL_ROWS = 200;

export function createCapabilities(s: Services, baseUrl: string) {
  function reportDocuments(rows: ReturnType<typeof s.reports.list>) {
    return {
      reports: rows.map((r) => ({
        ...r,
        presentation: stripVisualPreferences(r.presentation),
        url: `${baseUrl}/reports/${r.id}`,
      })),
    };
  }
  function reportBasis(p: Principal, source: z.output<typeof reportSource>) {
    if (source.kind === "query") return { query: source.query };
    const run = s.query.getQueryRun(p, source.run_id);
    return { query: run.query, presentation: run.presentation };
  }
  function define<I extends z.ZodType, O extends z.ZodObject>(
    key: keyof typeof capabilityTitles,
    description: string,
    inputSchema: I,
    outputSchema: O,
    execute: (p: Principal, i: z.output<I>) => unknown,
    telemetry?: (
      output: z.output<O>,
      input: z.output<I>,
    ) => Parameters<Services["usage"]["log"]>[4],
  ) {
    async function run(p: Principal, parsed: z.output<I>) {
      const start = performance.now();
      const delegated = key === "run_query";
      try {
        const result = outputSchema.parse(await execute(p, parsed));
        if (!delegated)
          s.usage.log(p, key, "ok", performance.now() - start, telemetry?.(result, parsed));
        return { ok: true as const, value: result };
      } catch (e) {
        const { error } = describeError(e);
        if (!delegated)
          s.usage.log(p, key, "error", performance.now() - start, {
            error_code: error.code,
          });
        return { ok: false as const, error };
      }
    }
    return {
      title: capabilityTitles[key],
      description,
      inputSchema,
      outputSchema,
      run,
      async invoke(p: Principal, input: unknown) {
        const start = performance.now();
        let parsed: z.output<I>;
        try {
          parsed = inputSchema.parse(input);
        } catch (e) {
          const { error } = describeError(e);
          s.usage.log(p, key, "error", performance.now() - start, {
            error_code: error.code,
          });
          return { ok: false as const, error };
        }
        return run(p, parsed);
      },
    };
  }
  return {
    search_catalog: define(
      "search_catalog",
      "检索可用指标、维度、业务术语和期间。",
      z.strictObject({
        terms: names
          .optional()
          .describe(
            "省略时返回可见目录的精简概览；传入业务术语或成员名时返回命中成员的完整定义、口径与 ai_context",
          ),
      }),
      z.object({
        domains: z.array(manifestSchema.shape.domains.element.extend({ member_count: z.int() })),
        member_counts: z.object({ metrics: z.int(), dimensions: z.int(), terms: z.int() }),
        measures: z.array(z.union([measure, catalogOverviewMeasure])),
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
      (o) => ({
        unmatched_count: o.unmatched_terms.length,
        row_count: o.matched_terms.length,
        subject: o.matched_terms.length
          ? {
              domains: o.domains.map((d) => d.id),
              metrics: o.measures.map((m) => m.id),
            }
          : undefined,
      }),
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
      (o, i) => ({
        subject: { dimensions: [i.dimension] },
        row_count: o.values.length,
        truncated: o.truncated,
      }),
    ),
    run_query: define(
      "run_query",
      "执行语义查询，返回 run_id、聚合结果、各列口径和控制台链接；run_id 可用于结果卡、构成记录、CSV 导出或保存报告。省略 presentation 时按查询形态选择默认图型。",
      queryInput.extend({ presentation: presentationIntent.optional() }),
      queryRunResponseDto.extend({
        presentation: presentationIntent,
        total_rows: z.int().nonnegative().optional(),
        truncated_for_model: z.boolean().optional(),
      }),
      async (p, i) => {
        const run = await s.query.runQuery(p, i.query, i.presentation, {
          source: "mcp",
        });
        const { result } = run;
        const output = { ...run, presentation: stripVisualPreferences(run.presentation) };
        if (result.rows.length <= AGGREGATE_MODEL_ROWS) return output;
        return {
          ...output,
          total_rows: result.rows.length,
          truncated_for_model: true,
          result: {
            ...result,
            rows: result.rows.slice(0, AGGREGATE_MODEL_ROWS),
            comparison_deltas: result.comparison_deltas?.filter(
              (delta) => delta.summary || delta.row < AGGREGATE_MODEL_ROWS,
            ),
            metadata: {
              ...result.metadata,
              suppressed_cells: result.metadata.suppressed_cells?.filter(
                (cell) => cell.summary || cell.row < AGGREGATE_MODEL_ROWS,
              ),
            },
          },
        };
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
      "生成查询结果的限时 CSV 导出，返回 MCP 资源与浏览器下载链接。",
      exportSource,
      z.object({ download_url: z.url(), resource_uri: z.url(), expires_at: z.iso.datetime() }),
      (p, i) => s.query.createExportTicket(p, i),
    ),
    find_reports: define(
      "find_reports",
      "查找可见报告，支持按范围和名称筛选。",
      listFilter.partial().strict(),
      reportList,
      (p, i) => reportDocuments(s.reports.list(p, i)),
    ),
    manage_report: define(
      "manage_report",
      "保存、更新、归档或恢复报告。",
      manage,
      reportList,
      (p, { operation: op }) => {
        if (op.action === "save") {
          const { action: _, source, ...report } = op;
          return reportDocuments([s.reports.create(p, { ...reportBasis(p, source), ...report })]);
        }
        if (op.action === "update") {
          const { action: _, report_id, if_revision, source, ...patch } = op;
          const data = source ? { ...reportBasis(p, source), ...patch } : patch;
          return reportDocuments([s.reports.update(p, report_id, data, if_revision)]);
        }
        return reportDocuments([s.reports[op.action](p, op.report_id, op.if_revision)]);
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
