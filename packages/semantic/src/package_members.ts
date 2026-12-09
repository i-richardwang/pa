import { z } from "zod";
import {
  TIME_BUCKET_KEY,
  id,
  label,
  decimals,
  predicates,
  nonNullScalar,
  valueFormat,
} from "./primitives.ts";
import { timeContract } from "./time_contract.ts";

const memberId = id.refine(
  (value) => value !== TIME_BUCKET_KEY,
  `${TIME_BUCKET_KEY} is reserved for the time axis`,
);
const named = { id, title: label, description: label };
const group = z.strictObject(named);
const observation = z.strictObject({
  id_dimension: id,
  date_dimension: id,
  title_dimension: id.optional(),
});
const sourceFields = {
  id,
  title: label,
  anchor_dataset: id,
  primary: z.boolean().optional(),
  reference_source: id.optional(),
  comparison_policy: z.enum(["calendar", "explicit_only"]).optional(),
};
export const manifestSchema = z.strictObject({
  schema_version: z.literal(2),
  id,
  title: label,
  org_scope: z.strictObject({
    title: label.optional(),
    primary: z.strictObject({ dimension: id, title: label }),
    department_tree: z
      .strictObject({
        id_dimension: id,
        label_dimension: id,
        path_column: id,
        label_path_column: id.optional(),
      })
      .optional(),
  }),
  time_sources: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({ ...sourceFields, kind: z.literal("calendar") }),
        z.strictObject({ ...sourceFields, kind: z.literal("observation"), observation }),
      ]),
    )
    .min(1),
  domains: z.array(group.extend({ time_source: id, synonyms: z.array(label).optional() })).min(1),
  dimension_groups: z.array(group).min(1),
});
export const dimension = z
  .strictObject({
    id: memberId,
    column: id,
    transform: z
      .strictObject({
        op: z.literal("substr"),
        start: z.int().positive(),
        length: z.int().positive(),
      })
      .optional(),
    type: z.enum(["string", "number", "boolean", "date"]),
    title: label.optional(),
    description: label.optional(),
    dimension_group: id.optional(),
    entity_label: id.optional(),
    value_order: z
      .array(nonNullScalar)
      .min(1)
      .refine((values) => new Set(values).size === values.length, "Duplicate value_order entry")
      .optional(),
    numeric_filterable: z.boolean().optional(),
    dimension_kind: z.enum(["categorical", "overlapping"]).optional(),
    user_note: z.union([label, z.boolean()]).optional(),
    ai_context: label.optional(),
    internal: z.boolean().optional(),
  })
  .refine(
    (d) => d.internal || (d.title && d.description && d.dimension_group),
    "Public dimension requires title, description and dimension_group",
  )
  .refine((d) => !d.numeric_filterable || d.type === "number", "Numeric filter needs number type")
  .refine(
    (d) =>
      d.value_order?.every((value) => typeof value === (d.type === "date" ? "string" : d.type)) ??
      true,
    "value_order must match the dimension type",
  );
const hierarchy = z.strictObject({
  id,
  title: label.optional(),
  levels: z
    .array(id)
    .min(1)
    .refine((levels) => new Set(levels).size === levels.length, "Duplicate hierarchy level"),
});
const recordSet = z.strictObject({
  ...named,
  record_key: id,
  entity_key: id,
  default_order: z.array(z.strictObject({ member: id, direction: z.enum(["asc", "desc"]) })).min(1),
  fields: z.array(z.strictObject({ member: id, title: label.optional() })).min(1),
});
const templateFields = {
  extends: id.optional(),
  dimensions: z
    .array(
      dimension.transform(({ user_note, ...fields }) => ({
        ...fields,
        user_note: user_note === true ? fields.description : user_note || undefined,
      })),
    )
    .default([]),
  hierarchies: z.array(hierarchy).default([]),
};
export const templateSchema = z.strictObject({ id, ...templateFields });
export const datasetSchema = z.strictObject({
  ...named,
  ...templateFields,
  parquet: z.string().regex(/^[a-z][a-z0-9_]*\.parquet$/),
  time_source: id,
  period_mode: z.enum(["monthly", "ytd_snapshot"]).default("monthly"),
  observation_scope: label,
  time_columns: z.strictObject({ period_month: id, year: id.optional(), month: id.optional() }),
  record_set: recordSet.optional(),
});
export type Dataset = z.infer<typeof datasetSchema>;
export type WhereClause =
  | { column: string; op: "one_of" | "none_of"; value: (string | number | boolean)[] }
  | { column: string; op: "gt" | "gte" | "lt" | "lte"; value: number }
  | { column: string; op: "between"; value: [number, number] }
  | { column: string; op: "is_not_null" }
  | {
      column: string;
      op: "gt_col" | "gte_col" | "lt_col" | "lte_col" | "lte_month_end_col";
      other_column: string;
    }
  | { and: WhereClause[] }
  | { or: WhereClause[] };
const where: z.ZodType<WhereClause> = z.lazy(() =>
  z.union([
    ...predicates("column"),
    z.strictObject({ column: id, op: z.literal("is_not_null") }),
    z.strictObject({
      column: id,
      op: z.enum(["gt_col", "gte_col", "lt_col", "lte_col", "lte_month_end_col"]),
      other_column: id,
    }),
    z.strictObject({ and: z.array(where).min(1) }),
    z.strictObject({ or: z.array(where).min(1) }),
  ]),
);
const conditions = z.union([where, z.array(where).min(1)]).optional();
const countAgg = z.strictObject({ op: z.literal("count"), where: conditions });
const columnAgg = z.strictObject({
  op: z.enum(["count_distinct", "sum", "avg", "min", "max"]),
  column: id,
  where: conditions,
});
const additiveAgg = z.discriminatedUnion("op", [
  countAgg,
  columnAgg.extend({ op: z.literal("sum") }),
]);
const aggregation = z.union([
  countAgg,
  columnAgg,
  z.strictObject({ op: z.literal("period_average"), value: additiveAgg, where: conditions }),
]);
export type Formula =
  | { metric: string; missing?: "null" | "zero" }
  | { op: "ratio" | "add" | "sub" | "mul"; left: Formula; right: Formula }
  | { op: "availability_guard"; value: Formula; availability: Formula };
const formula: z.ZodType<Formula> = z.lazy(() =>
  z.union([
    z.strictObject({ metric: id, missing: z.enum(["null", "zero"]).optional() }),
    z.strictObject({ op: z.enum(["ratio", "add", "sub", "mul"]), left: formula, right: formula }),
    z.strictObject({ op: z.literal("availability_guard"), value: formula, availability: formula }),
  ]),
);
const metricFields = {
  ...named,
  id: memberId,
  domain: id.optional(),
  format: valueFormat,
  decimals: decimals.optional(),
  time_contract: timeContract,
  capabilities: z.strictObject({ percent_of_total: z.boolean() }).optional(),
  guards: z
    .array(
      z.strictObject({
        kind: z.literal("minimum_support"),
        support_metric: id,
        threshold: z.int().positive(),
      }),
    )
    .optional(),
  incompatible_dimensions: z.array(z.strictObject({ dimension: id, reason: label })).optional(),
  sensitivity: z.literal("restricted").optional(),
  ai_context: label.optional(),
  internal: z.boolean().optional(),
};
export const metricSchema = z
  .union([
    z.strictObject({
      ...metricFields,
      dataset: id,
      agg: aggregation,
      drilldown: z.strictObject({ record_set: id }).optional(),
    }),
    z.strictObject({
      ...metricFields,
      formula,
      drilldown: z.strictObject({ from: id }).optional(),
    }),
  ])
  .refine((m) => m.internal || m.domain, "Public metric requires domain");
export type Metric = z.infer<typeof metricSchema>;
const mapping = z.strictObject({ org_scope: id, department_path_column: id.nullable().optional() });
export const policiesSchema = z.strictObject({
  row_level: z.strictObject({
    default_mapping: mapping,
    datasets: z.record(id, mapping).optional(),
  }),
  sensitive_domains: z.array(
    z.strictObject({
      id,
      title: label,
      description: label.optional(),
      domains: z.array(id).optional(),
      allowed_roles: z.array(z.enum(["viewer", "analyst", "admin"])).optional(),
    }),
  ),
});
