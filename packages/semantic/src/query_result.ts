import { z } from "zod";
import { valueFormat, decimals } from "./primitives.ts";
import { valueBasis } from "./time_contract.ts";

const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export type Scalar = z.infer<typeof scalar>;
const row = z.record(z.string(), scalar);
export type ResultRow = z.infer<typeof row>;
const wave = z.object({ id: z.string(), date: z.string(), title: z.string() });
export type Wave = z.infer<typeof wave>;
const sourceContext = z.object({
  actualThrough: z.string().nullable(),
  availableThrough: z.string().nullable(),
  occurrences: z.array(wave).optional(),
});
export type SourceContext = z.infer<typeof sourceContext>;
const timeContext = z.record(z.string(), sourceContext);
export type TimeContext = z.infer<typeof timeContext>;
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
  drilldown_available: z.boolean().optional(),
  user_note: z.union([z.string(), z.boolean()]).optional(),
});
export type ColumnMetadata = z.infer<typeof column>;
export const queryResult = z.object({
  columns: z.array(column),
  rows: z.array(row),
  summary_rows: z.array(row),
  metadata: z.object({
    as_of_month: z.string(),
    time_context: timeContext,
    observation_scopes: z.array(z.string()),
    org_scope_summary: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("all") }),
      z.object({
        kind: z.literal("scoped"),
        organizations: z.array(z.string()).optional(),
        department_ids: z.array(z.string()).optional(),
      }),
    ]),
    suppressed_count: z.int(),
    suppressed_cells: z
      .array(z.object({ row: z.int(), column: z.string(), summary: z.boolean() }))
      .optional(),
    selection_scope: z.object({ anchor_bucket: z.int(), limit: z.int().optional() }),
    duration_ms: z.number(),
    snapshot_fingerprint: z.string(),
    buckets: z.array(bucket),
  }),
});
export type QueryResult = z.infer<typeof queryResult>;
export const recordsPage = z.object({
  record_set_id: z.string(),
  title: z.string(),
  description: z.string(),
  fields: z.array(z.object({ member: z.string(), title: z.string() })),
  rows: z.array(row),
  total_matched: z.int().nonnegative(),
  offset: z.int().nonnegative(),
  limit: z.int().positive(),
  has_more: z.boolean(),
  data_as_of: z.string(),
});
