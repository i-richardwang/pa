import { z } from "zod";
import {
  COLUMN_REF_RE,
  CallGroupingSchema,
  ColumnNameSchema,
  DomainSchema,
  IDENT_RE,
  IdentSchema,
  ParamDefSchema,
  QuantityKindSchema,
  TrustBadgeSchema,
  ValueUnitSchema,
} from "./schema_primitives.ts";

export const JOIN_STEP_OPS = [
  "left_join",
  "full_join",
  "inner_join",
  "semi_join",
  "anti_join",
] as const;
export type JoinStepOp = (typeof JOIN_STEP_OPS)[number];
export const STEP_OPS = [
  "scan",
  "survey_summarize",
  "attach_survival",
  "call",
  "filter",
  "select",
  "derive",
  "dedupe",
  "window",
  "aggregate",
  "union",
  "sort_limit",
  ...JOIN_STEP_OPS,
] as const;

const COLUMN = "[a-z_][a-z0-9_]*";
const textOf = (pattern: string) => z.string().regex(new RegExp(`^(?:${pattern})$`));

const stepRef = z.string().regex(IDENT_RE);
const column = z.string().regex(COLUMN_REF_RE);
const joinKey = textOf(`${COLUMN}(?: = ${COLUMN})?`);
const order = textOf(`${COLUMN} (?:asc|desc)`);
export const MeasureLabelSchema = z.strictObject({
  title: z.string().optional(),
  quantity: QuantityKindSchema.optional(),
  value_unit: ValueUnitSchema.optional(),
});
export type MeasureLabel = z.infer<typeof MeasureLabelSchema>;
const label = MeasureLabelSchema.shape;

/** SQL text, or the syntax tree of the few expressions no text parses back to unchanged. */
const HybridExprSchema = z.union([z.string().min(1), z.looseObject({ kind: z.string().min(1) })]);
export type HybridExpr = z.infer<typeof HybridExprSchema>;
const time = z.union([z.string().min(1), z.looseObject({ mode: z.string().min(1) })]);

const MEASURE_OPS = [
  "count",
  "count_distinct",
  "sum",
  "avg",
  "min",
  "max",
  "quantile",
  "corr",
] as const;
export const MeasureOpSchema = z.enum(MEASURE_OPS);
export type MeasureOp = z.infer<typeof MeasureOpSchema>;

const leaf = { where: HybridExprSchema.optional(), ...label };
const HybridLeafMeasureSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("count"), column: column.optional(), ...leaf }),
  z.strictObject({ op: z.enum(["count_distinct", "sum", "avg", "min", "max"]), column, ...leaf }),
  z.strictObject({
    op: z.literal("quantile"),
    column,
    quantile: z.number().min(0).max(1),
    ...leaf,
  }),
  z.strictObject({ op: z.literal("corr"), column, column_b: column, ...leaf }),
]);
export type HybridMeasure =
  | z.infer<typeof HybridLeafMeasureSchema>
  | (MeasureLabel & {
      op: "safe_ratio";
      numerator: HybridMeasure;
      denominator: HybridMeasure;
    });
export const HybridMeasureSchema: z.ZodType<HybridMeasure> = z.lazy(() =>
  z.union([
    HybridLeafMeasureSchema,
    z.strictObject({
      op: z.literal("safe_ratio"),
      numerator: HybridMeasureSchema,
      denominator: HybridMeasureSchema,
      ...label,
    }),
  ]),
);

export const HybridWindowExprSchema = z.strictObject({
  fn: z.enum([
    "row_number",
    "rank",
    "dense_rank",
    "lag",
    "lead",
    "first_value",
    "last_value",
    "sum",
    "avg",
    "min",
    "max",
    "count",
  ]),
  column: column.optional(),
  offset: z.number().int().min(1).max(1000).optional(),
  /** `running` accumulates up to the current row; `partition` spans the whole partition. */
  frame: z.enum(["running", "partition"]).optional(),
  ...label,
});
export type HybridWindowExpr = z.infer<typeof HybridWindowExprSchema>;

export const HybridDerivedColSchema = z.union([
  z.string().min(1),
  z.strictObject({ expr: HybridExprSchema, ...label }),
]);
export type HybridDerivedCol = z.infer<typeof HybridDerivedColSchema>;

export const HybridHorizonGuardSchema = z.strictObject({
  anchor_col: column,
  window: textOf(String.raw`\d+ (?:day|month|year)`),
  policy: z.enum(["exclude_immature", "flag_immature"]),
  flag_column: z.string().optional(),
});
export type HybridHorizonGuard = z.infer<typeof HybridHorizonGuardSchema>;

const orgAttribution = z.union([
  z.enum(["left", "right"]),
  z.strictObject({
    mode: z.enum(["left", "right", "explicit"]),
    org_column: column.optional(),
    context_label: z.string().min(1).optional(),
  }),
]);
const selectCol = z.union([
  textOf(`${COLUMN}(?: as ${COLUMN})?`),
  z.strictObject({ column, as: ColumnNameSchema.optional(), title: z.string() }),
]);
const callArg = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.looseObject({ kind: z.string().min(1) }),
]);

const step = { id: stepRef, label: z.string().optional() };
const cols = z.record(ColumnNameSchema, HybridDerivedColSchema);
const measures = z.record(ColumnNameSchema, HybridMeasureSchema);

/** One step in the form a unit is published in: no aliases, every leaf a single line of SQL. */
export const CanonicalHybridStepSchema = z.discriminatedUnion("op", [
  z.strictObject({
    ...step,
    op: z.literal("scan"),
    source: IdentSchema,
    time,
    alias_org_context: z.string().min(1).optional(),
  }),
  z.strictObject({
    ...step,
    op: z.literal("survey_summarize"),
    source: IdentSchema,
    time,
    where: HybridExprSchema.optional(),
    answer_derive: cols.optional(),
    by: z.array(column),
    measures,
    alias_org_context: z.string().min(1).optional(),
  }),
  z.strictObject({
    ...step,
    op: z.literal("attach_survival"),
    from: stepRef,
    source: IdentSchema,
    time,
    entity_col: column,
    extra_on: z.array(joinKey).optional(),
    right_prefix: IdentSchema.optional(),
    horizon_guard: HybridHorizonGuardSchema.optional(),
  }),
  z.strictObject({
    ...step,
    op: z.literal("call"),
    unit_id: IdentSchema,
    version: z.string().min(1).optional(),
    group_by: CallGroupingSchema.optional(),
    args: z.record(IdentSchema, callArg).optional(),
  }),
  z.strictObject({ ...step, op: z.literal("filter"), from: stepRef, where: HybridExprSchema }),
  z.strictObject({
    ...step,
    op: z.literal("select"),
    from: stepRef,
    cols: z.array(selectCol).min(1),
  }),
  z.strictObject({ ...step, op: z.literal("derive"), from: stepRef, cols }),
  z.strictObject({
    ...step,
    op: z.literal("dedupe"),
    from: stepRef,
    by: z.array(column).min(1),
    order: z.array(order),
    keep: z.enum(["first", "last"]),
  }),
  z.strictObject({
    ...step,
    op: z.literal("window"),
    from: stepRef,
    by: z.array(column),
    order: z.array(order),
    functions: z.record(ColumnNameSchema, HybridWindowExprSchema),
  }),
  z.strictObject({
    ...step,
    op: z.literal("aggregate"),
    from: stepRef,
    by: z.array(column),
    measures,
  }),
  z.strictObject({
    ...step,
    op: z.literal("union"),
    inputs: z.array(stepRef).min(2),
    mode: z.enum(["all", "distinct"]),
  }),
  z.strictObject({
    ...step,
    op: z.literal("sort_limit"),
    from: stepRef,
    order: z.array(order).min(1),
    limit: z.number().int().min(1).optional(),
  }),
  z.strictObject({
    ...step,
    op: z.enum(JOIN_STEP_OPS),
    left: stepRef,
    right: stepRef,
    on: z.array(joinKey),
    right_prefix: IdentSchema.optional(),
    org_attribution: orgAttribution.optional(),
    horizon_guard: HybridHorizonGuardSchema.optional(),
  }),
]);
export type CanonicalHybridStep = z.infer<typeof CanonicalHybridStepSchema>;

/** A unit's recipe as it crosses the wire. */
export const HybridUnitSchema = z.strictObject({
  id: IdentSchema,
  title: z.string().min(1),
  description: z.string().optional(),
  domain: DomainSchema.optional(),
  primary_measure: IdentSchema.optional(),
  version: z.string().min(1),
  status: TrustBadgeSchema,
  space: z.enum(["personal", "certified"]),
  params: z.array(ParamDefSchema).default([]),
  steps: z.array(CanonicalHybridStepSchema).min(1),
  output: stepRef,
  lineage: z.strictObject({ parent_id: IdentSchema, parent_version: z.string().min(1) }).optional(),
});
export type CanonicalHybridUnit = Omit<z.infer<typeof HybridUnitSchema>, "params"> & {
  params?: z.infer<typeof ParamDefSchema>[];
};

export const BasedOnSchema = z.strictObject({
  unit_id: IdentSchema,
  version: z.string().min(1).optional(),
});
export type BasedOn = z.infer<typeof BasedOnSchema>;

const aggregateBodyShape = {
  source: IdentSchema,
  time: z.string().trim().min(1),
  where: z.string().trim().min(1).optional(),
  measures: measures.refine((m) => Object.keys(m).length > 0, "measures 至少需要声明 1 个度量"),
};
export const AggregateBodySchema = z.strictObject(aggregateBodyShape);
export type AggregateBody = z.infer<typeof AggregateBodySchema>;

/** Single-source aggregate shorthand that desugars mechanically into a standard Hybrid unit. */
export const AggregateShorthandSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  ...aggregateBodyShape,
  based_on: BasedOnSchema.optional(),
  primary_measure: IdentSchema.optional(),
});
export type AggregateShorthand = z.infer<typeof AggregateShorthandSchema>;
