import { z } from "zod";
const name = z.string().regex(/^[a-z][a-z0-9_]*$/);
const text = z.string().min(1);
const contract = z.strictObject({
  aggregation: z.enum(["last", "sum", "average", "recompute"]),
  window: z.enum(["selected", "year_to_date", "ytd"]),
  grain: z.literal("month").optional(),
});
const calculation = {
  metric_domain_id: text.optional(),
  time_contract: contract.optional(),
  decimals: z.int().optional(),
  ai_context: text.optional(),
  sensitivity: z.literal("restricted").optional(),
  result_guards: z
    .array(
      z.strictObject({
        kind: z.literal("minimum_support"),
        support_measure: name,
        threshold: z.int().positive(),
      }),
    )
    .optional(),
  incompatible_dimensions: z.array(z.strictObject({ member: name, reason: text })).optional(),
};
const selection = z.object({
  record_set: name,
  selection: z.discriminatedUnion("kind", [
    z.object({ kind: z.enum(["self", "numerator"]) }),
    z.object({ kind: z.literal("measure"), member: name }),
  ]),
});
const meta = z.object({
  ...calculation,
  internal: z.boolean().optional(),
  dimension_group: name.optional(),
  dimension_kind: z.enum(["categorical", "overlapping"]).optional(),
  entity_label: name.optional(),
  numeric_filterable: z.boolean().optional(),
  user_note: z.union([z.boolean(), text]).optional(),
  value_order: z.array(z.union([text, z.number(), z.boolean()])).optional(),
  report_calculations: z.array(z.literal("percent_of_total")).optional(),
  underlying_records: selection.optional(),
});
const member = z.object({
  name,
  title: text.optional(),
  description: text.optional(),
  type: text,
  sql: text.optional(),
  format: text.optional(),
  decimals: z.int().optional(),
  public: z.boolean().optional(),
  meta: meta.default({}),
  filters: z.array(z.strictObject({ sql: text })).optional(),
  rolling_window: z
    .strictObject({
      trailing: text.optional(),
      type: text.optional(),
      offset: text.optional(),
      granularity: text.optional(),
    })
    .optional(),
});
export type V1Member = z.infer<typeof member>;
export const cube = z.object({
  name,
  title: text,
  description: text,
  sql: text.optional(),
  extends: name.optional(),
  meta: z
    .object({
      model_role: z.literal("template").optional(),
      period_mode: z.enum(["monthly", "ytd_snapshot"]).optional(),
    })
    .optional(),
  joins: z.never().optional(),
  dimensions: z.array(member).default([]),
  measures: z.array(member).default([]),
  hierarchies: z
    .array(z.object({ name, title: text.optional(), levels: z.array(name) }))
    .default([]),
});
export type V1Cube = z.infer<typeof cube>;
const includes = z.union([z.literal("*"), z.array(name)]);
const policy = z.strictObject({
  group: name.optional(),
  groups: z.array(name).optional(),
  member_level: z.strictObject({ includes }),
  row_level: z.union([
    z.strictObject({ allow_all: z.literal(true) }),
    z.strictObject({
      filters: z
        .array(
          z.strictObject({
            member: name,
            operator: z.literal("equals"),
            values: z.literal("securityContext.data_scope.values"),
          }),
        )
        .length(1),
    }),
  ]),
});
const recordSet = z.strictObject({
  title: text,
  description: text,
  record_key: name,
  entity_key: name,
  entity_order: z.array(z.strictObject({ member: name, direction: z.enum(["asc", "desc"]) })),
  fields: z.array(z.strictObject({ member: name, title: text.optional() })),
});
export const view = z.object({
  name,
  meta: z.object({
    query_surface: z.enum(["metric_source", "detail"]),
    time_source: name,
    observation_scope: text,
    time_anchor_measure: name.optional(),
    record_sets: z.record(name, recordSet).optional(),
  }),
  cubes: z.array(z.strictObject({ join_path: name, includes })).length(1),
  access_policy: z.array(policy).min(1),
});
export type V1View = z.infer<typeof view>;
const ref = z.strictObject({ metric_id: text, missing: z.enum(["null", "zero"]) });
const formal = z.object({
  ...calculation,
  name,
  title: text,
  description: text,
  format: text.optional(),
  host_view: name,
  node: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("ratio"),
      numerator: ref,
      denominator: ref,
      division_by_zero: z.literal("null"),
    }),
    z.strictObject({
      kind: z.literal("availability_guard"),
      value: ref,
      availability: ref,
      unavailable: z.literal("null"),
    }),
  ]),
  record_projection: z.object({ underlying_records: selection }).optional(),
});
export type V1Formal = z.infer<typeof formal>;
export const v1Manifest = z.object({
  schema_version: z.literal(1),
  id: name,
  title: text.optional(),
  model_path: text,
  access_scope: z.object({ title: text }),
  time_sources: z.array(
    z.object({
      id: name,
      title: text,
      reference_source: name.optional(),
      primary: z.boolean(),
      comparison_policy: z.enum(["calendar", "explicit_only"]),
      observation: z
        .strictObject({ id_member: name, date_member: name, title_member: name.optional() })
        .optional(),
    }),
  ),
  taxonomy: z.object({
    metric_domains: z.array(
      z.object({
        id: text,
        title: text,
        description: text,
        time_source: name,
        synonyms: z.array(text),
      }),
    ),
    dimension_groups: z.array(z.object({ name, title: text, description: text })),
  }),
  formal_metrics: z.array(formal),
});
