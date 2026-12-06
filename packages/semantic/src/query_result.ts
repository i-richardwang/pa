import { z } from "zod";
import { calcOperand, valueFormat, decimals, name, orgScope, nonNullScalar } from "./primitives.ts";
import { requireReference, type SemanticCatalog } from "./package_schema.ts";
import { valueBasis, yearMonth } from "./time_contract.ts";

export const scalar = nonNullScalar.nullable();
export type Scalar = z.infer<typeof scalar>;
export const row = z.record(z.string(), scalar);
export type ResultRow = z.infer<typeof row>;
export const wave = z.object({ id: z.string(), date: z.string(), title: z.string() });
export type Wave = z.infer<typeof wave>;
const sourceContext = z.object({
  actualThrough: yearMonth.nullable(),
  availableThrough: yearMonth.nullable(),
  occurrences: z.array(wave).optional(),
});
export type SourceContext = z.infer<typeof sourceContext>;
export const timeContext = z.record(z.string(), sourceContext);
export type TimeContext = z.infer<typeof timeContext>;
export function resolveTimeReferences(
  catalog: Pick<SemanticCatalog, "manifest">,
  context: TimeContext,
) {
  const sources = new Map(catalog.manifest.time_sources.map((s) => [s.id, s]));
  const result = { ...context };
  for (const [id, ctx] of Object.entries(context)) {
    let source = requireReference(sources, id);
    if (!source.reference_source) continue;
    while (source.reference_source && Object.hasOwn(context, source.id))
      source = requireReference(sources, source.reference_source);
    result[id] = { ...ctx, actualThrough: context[source.id]?.availableThrough ?? null };
  }
  return result;
}

const period = z.object({ from: z.string(), to: z.string() });
const observation = z.object({
  status: z.enum(["observed", "no_release", "not_observed"]),
  occurrence: wave.optional(),
});
const bucket = period.extend({
  kind: z.enum(["primary", "comparison"]),
  observation: observation.optional(),
});
export type Bucket = z.infer<typeof bucket>;
const column = z.object({
  key: z.string(),
  title: z.string(),
  role: z.enum(["time", "dimension", "measure"]),
  label_for: z.string().optional(),
  metric: z.string().optional(),
  format: valueFormat.optional(),
  decimals: decimals.optional(),
  value_basis: valueBasis.optional(),
  period: period.optional(),
  observation: observation.optional(),
  periods: z.array(bucket.extend({ evaluated: period.optional() })).optional(),
  additive: z.boolean().optional(),
  formula_summary: z.string().optional(),
  minimum_support: z.number().optional(),
  provenance: z
    .object({
      kind: z.enum(["metric", "percent_of_total", "calc"]),
      metric: z.string().optional(),
      op: z.enum(["+", "-", "*", "/", "pct_diff"]).optional(),
      left: calcOperand.optional(),
      right: calcOperand.optional(),
      over_dimension: z.string().optional(),
    })
    .optional(),
  locked_single_value: z.boolean().optional(),
  drilldown_available: z.boolean().optional(),
  user_note: z.string().optional(),
});
export type ColumnMetadata = z.infer<typeof column>;
const comparisonPair = z.object({
  primary_bucket: z.int().nonnegative(),
  comparison_bucket: z.int().nonnegative(),
  label: z.string(),
});
const comparisonDelta = z.object({
  primary_bucket: z.int().nonnegative(),
  comparison_bucket: z.int().nonnegative(),
  row: z.int().nonnegative(),
  summary: z.boolean(),
  column: z.string(),
  value: z.number().nullable(),
  format: valueFormat,
  decimals: decimals.optional(),
});
export const queryResult = z.object({
  structure_title: z.string().optional(),
  totals: z
    .object({
      metrics: z.array(
        z.object({
          column: z.string(),
          label: z.string(),
          value: scalar,
          format: valueFormat,
          decimals: decimals.optional(),
          period: period.extend({ label: z.string() }).optional(),
          comparisons: z.array(
            z.object({
              label: z.string(),
              value: z.number().nullable(),
              format: valueFormat,
              decimals: decimals.optional(),
            }),
          ),
        }),
      ),
    })
    .optional(),
  columns: z.array(column),
  rows: z.array(row),
  summary_rows: z.array(row),
  comparison_deltas: z.array(comparisonDelta).optional(),
  metadata: z.object({
    as_of_month: z.string(),
    time_context: timeContext,
    observation_scopes: z.array(z.string()),
    org_scope_summary: orgScope,
    suppressed_count: z.int(),
    suppressed_cells: z
      .array(z.object({ row: z.int(), column: z.string(), summary: z.boolean() }))
      .optional(),
    selection_scope: z.object({ anchor_bucket: z.int(), limit: z.int().optional() }),
    duration_ms: z.number(),
    snapshot_fingerprint: z.string(),
    buckets: z.array(bucket),
    comparison_pairs: z.array(comparisonPair).optional(),
  }),
});
export type QueryResult = z.infer<typeof queryResult>;
export const recordsPage = z.object({
  record_set_id: z.string(),
  title: z.string(),
  period_label: z.string().min(1),
  description: z.string(),
  fields: z.array(z.object({ member: z.string(), title: z.string() })),
  rows: z.array(row),
  total_matched: z.int().nonnegative(),
  offset: z.int().nonnegative(),
  limit: z.int().positive(),
  has_more: z.boolean(),
  data_as_of: name,
  data_changed: z.boolean().optional(),
  expected_as_of: z.string().optional(),
  truncated: z.boolean().optional(),
});
export type RecordsPage = z.infer<typeof recordsPage>;
