import {
  isRecord,
  ISO_DATE_RE,
  isValidIsoDate,
  TrustBadgeSchema,
  type TrustBadge,
  QuantityKindSchema as quantity,
  ScalarSchema as scalar,
  ScalarTypeSchema as scalarType,
  TimeUnitSchema,
  ValueUnitSchema,
  type ValueUnit,
  CalendarGrainSchema,
  type CalendarGrain,
} from "../protocol/schema_primitives.ts";
import { z } from "zod";
import {
  COLUMN_REF_RE,
  DomainSchema,
  IDENT_RE,
  IdentSchema,
  OrderSpecSchema,
  ParamDefSchema,
  type OrderSpec,
  type ParamDef,
  type ParamType,
} from "../protocol/schema_primitives.ts";
import { ClockSpecSchema, type ClockSpec } from "../protocol/clock.ts";
import {
  HybridWindowExprSchema,
  MeasureLabelSchema,
  type HybridWindowExpr,
  type MeasureLabel,
} from "../protocol/hybrid_shape.ts";
import {
  HorizonGuardSchema,
  TimeBindingSchema,
  TimeExprSchema,
  type HorizonGuard,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import type { TimeUnit } from "../protocol/schema_primitives.ts";
import {
  diagnostic,
  KernelError,
  own,
  type KernelDiagnostic,
  type QuantityKind,
  type Scalar,
  type ScalarType,
} from "../protocol/types.ts";

export type BinaryOp =
  | "+"
  | "-"
  | "*"
  | "/"
  | "safe_div"
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "and"
  | "or";
type UnaryOp = "not" | "is_null" | "is_not_null";

export type Expr =
  | { kind: "lit"; value: Scalar; scalar?: ScalarType }
  | { kind: "col"; name: string }
  | { kind: "param"; name: string }
  | { kind: "binary"; op: BinaryOp; left: Expr; right: Expr }
  | { kind: "unary"; op: UnaryOp; arg: Expr }
  | { kind: "in_set"; arg: Expr; values: Expr[] }
  | { kind: "contains"; arg: Expr; value: Expr }
  | { kind: "case_when"; branches: { when: Expr; result: Expr }[]; else?: Expr }
  | { kind: "coalesce"; args: Expr[] }
  | { kind: "date_diff"; unit: TimeUnit; from: Expr; to: Expr }
  | { kind: "date_trunc"; unit: CalendarGrain; arg: Expr }
  | { kind: "extract"; part: "year" | "month"; arg: Expr }
  | { kind: "time_eval"; time: TimeExpr };

export interface JoinKeyPair {
  left: string;
  right: string;
}
export type WindowExpr = HybridWindowExpr;
export type LeafMeasure = MeasureLabel & { where?: Expr } & (
    | { op: "count"; column?: string }
    | { op: "count_distinct" | "sum" | "avg" | "min" | "max"; column: string }
    | { op: "quantile"; column: string; quantile: number }
    | { op: "corr"; column: string; column_b: string }
  );
/** `safe_ratio` re-derives a rate from two measures; row conditions belong on its parts. */
type RatioMeasure = MeasureLabel & {
  op: "safe_ratio";
  numerator: MeasureSpec;
  denominator: MeasureSpec;
};
export type MeasureSpec = LeafMeasure | RatioMeasure;
/** Leaf measures of a (possibly nested) `safe_ratio`, in reading order. */
export function measureLeaves(m: MeasureSpec): LeafMeasure[] {
  return m.op === "safe_ratio"
    ? [...measureLeaves(m.numerator), ...measureLeaves(m.denominator)]
    : [m];
}

/** Value columns a leaf measure reads (not its `where`). */
export function leafColumns(m: LeafMeasure): string[] {
  if (m.op === "corr") return [m.column, m.column_b];
  return m.column ? [m.column] : [];
}

/** Aggregates of values keep their input unit and quantity. Counts and correlations do not. */
export function measureValueColumn(m: LeafMeasure): string | undefined {
  return m.op === "count" || m.op === "count_distinct" || m.op === "corr" ? undefined : m.column;
}

/** Every column a measure reads, its `where` conditions included. */
export function measureColumns(m: MeasureSpec): string[] {
  return measureLeaves(m).flatMap((l) => [
    ...leafColumns(l),
    ...(l.where ? exprColumns(l.where) : []),
  ]);
}

export interface OrgAttribution {
  mode: "left" | "right" | "explicit";
  org_column?: string;
  context_label?: string;
}
/** Exact storage type of a column, verified against the live relation's schema. */
export type PhysicalScalarType =
  | "utf8"
  | "boolean"
  | "date"
  | "timestamp"
  | "timestamptz"
  | "int32"
  | "int64"
  | "float32"
  | "float64"
  | "decimal";
export const PHYSICAL_SCALAR: Readonly<Record<PhysicalScalarType, ScalarType>> = {
  utf8: "string",
  boolean: "boolean",
  date: "date",
  timestamp: "timestamp",
  timestamptz: "timestamp",
  int32: "number",
  int64: "number",
  float32: "number",
  float64: "number",
  decimal: "number",
};
/** Storage type a scalar uniquely determines; multi-representation scalars (`number`, `timestamp`) stay `undefined` (fail-closed). */
export const defaultPhysicalType = (scalar: ScalarType): PhysicalScalarType | undefined =>
  scalar === "string" ? "utf8" : scalar === "boolean" || scalar === "date" ? scalar : undefined;

export interface ColumnSpec {
  hidden?: boolean;
  groupable?: boolean;
  display_order?: number;
  scalar: ScalarType;
  /** Declared storage type; verified against the live relation, which also stamps it when absent. */
  physical_type?: PhysicalScalarType;
  title: string;
  /** Optional usage note surfaced in agent instructions without cluttering reader-facing column titles. */
  description?: string;
  /**
   * `entity_key`: subject key of the source's rows; `reference_key`: key of another referenced
   * entity (e.g. a manager); `anonymous_key`: survey response key.
   */
  identity?: {
    entity: string;
    class: "entity_key" | "reference_key" | "anonymous_key";
    person_entity?: boolean;
  };
  pii?: boolean;
  quantity?: QuantityKind;
  value_unit?: ValueUnit;
  ordered_values?: string[];
  sensitivity?: string[];
}

interface NodeBase {
  id: string;
  label?: string;
  /** Bound by the package loader only. Survives call expansion without rewriting authored logic. */
  legacy_unit?: { key: string; unit: ValueUnit };
}
export interface ScanNode extends NodeBase {
  op: "scan";
  source: string;
  time: TimeBinding;
  alias_org_context?: string;
}
/** The only reader of strict-anonymous sources: a safe-slice cube masked below k at its exit. */
export interface SurveySummarizeNode extends NodeBase {
  op: "survey_summarize";
  source: string;
  time: TimeBinding;
  /** Safe-slice equality / IN / same-column OR and time-column comparisons joined by AND. */
  where?: Expr;
  /** Row-level transforms over answer columns only (e.g. eNPS points). */
  answer_derive?: Record<string, DerivedColumn>;
  /** Safe-slice dimensions and the source time column. */
  group_by: string[];
  /** Optional `dimensions` parameter expanded before `group_by`. */
  group_by_param?: string;
  measures: Record<string, MeasureSpec>;
  alias_org_context?: string;
}
/** The only reader of `entity_survival` sources: a LEFT JOIN on the entity key of an entity stream. */
export interface AttachSurvivalNode extends NodeBase {
  op: "attach_survival";
  input: string;
  source: string;
  time: TimeBinding;
  /** Entity key column of `input` matched against the survival source's entity key. */
  entity_col: string;
  /** Additional equality keys, e.g. a checkpoint month against the status month. */
  extra_on?: JoinKeyPair[];
  right_prefix?: string;
  horizon_guard?: HorizonGuard;
}
export type CallArg = Expr | TimeExpr | { kind: "dimensions"; columns: string[] };
export interface CallNode extends NodeBase {
  op: "call";
  unit_id: string;
  version?: string;
  args: Record<string, CallArg>;
}
export interface FilterNode extends NodeBase {
  op: "filter";
  input: string;
  predicate: Expr;
}
export interface SelectItem {
  column: string;
  as?: string;
  title?: string;
}
export interface SelectNode extends NodeBase {
  op: "select";
  input: string;
  columns: SelectItem[];
  /** Optional `dimensions` parameter expanded as pass-through columns before `columns`. */
  columns_param?: string;
}
export interface DerivedColumn extends MeasureLabel {
  expr: Expr;
}
export interface DeriveNode extends NodeBase {
  op: "derive";
  input: string;
  columns: Record<string, DerivedColumn>;
}
export interface DedupeNode extends NodeBase {
  op: "dedupe";
  input: string;
  partition_by: string[];
  order_by: OrderSpec[];
  keep: "first" | "last";
}
export interface JoinNode extends NodeBase {
  op: "join";
  left: string;
  right: string;
  join_type: "inner" | "left" | "full" | "semi" | "anti";
  on: JoinKeyPair[];
  /** Optional `dimensions` parameter expanded as same-name equality keys before `on`. */
  on_param?: string;
  right_prefix?: string;
  org_attribution?: OrgAttribution;
  horizon_guard?: HorizonGuard;
}
export interface WindowNode extends NodeBase {
  op: "window";
  input: string;
  partition_by: string[];
  order_by: OrderSpec[];
  functions: Record<string, WindowExpr>;
}
export interface AggregateNode extends NodeBase {
  op: "aggregate";
  input: string;
  group_by: string[];
  /** Optional `dimensions` parameter expanded before `group_by`. */
  group_by_param?: string;
  measures: Record<string, MeasureSpec>;
}
export interface UnionNode extends NodeBase {
  op: "union";
  inputs: string[];
  mode: "all" | "distinct";
}
export interface SortLimitNode extends NodeBase {
  op: "sort_limit";
  input: string;
  order_by: OrderSpec[];
  limit?: number;
}
export type GraphNode =
  | ScanNode
  | CallNode
  | FilterNode
  | SelectNode
  | DeriveNode
  | DedupeNode
  | JoinNode
  | WindowNode
  | AggregateNode
  | UnionNode
  | SortLimitNode
  | SurveySummarizeNode
  | AttachSurvivalNode;
export type GraphOp = GraphNode["op"];

/** Compatibility annotations belong to the exact published metric, independent of its sources. */
const LegacyUnitsSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]*@[0-9A-Za-z][0-9A-Za-z.+-]*$/),
  ValueUnitSchema,
);
export type LegacyUnits = z.infer<typeof LegacyUnitsSchema>;

export function parseLegacyUnits(document: unknown): LegacyUnits {
  const result = LegacyUnitsSchema.safeParse(document);
  if (result.success) return result.data;
  throw new KernelError(
    result.error.issues.map((issue) =>
      diagnostic(
        "CATALOG_INVALID",
        "",
        `历史单位「${issue.path.join(".")}」不合法`,
        "请按 指标标识@版本 登记主度量单位",
      ),
    ),
  );
}

/** Attach the legacy primary reading once, before a package unit is registered or inlined. */
export function bindLegacyUnit(
  unit: AnalysisUnit,
  legacyUnits: Readonly<LegacyUnits> = {},
  historicalSnapshot = false,
): AnalysisUnit {
  const id = `${unit.id}@${unit.version}`;
  const declared = legacyUnits[id];
  if (!declared && !historicalSnapshot) return unit;
  const key = unit.primary_measure;
  const targets = key
    ? unit.nodes.flatMap((node) => {
        const spec =
          node.op === "derive"
            ? node.columns[key]
            : node.op === "aggregate" || node.op === "survey_summarize"
              ? node.measures[key]
              : undefined;
        return spec ? [{ node, spec }] : [];
      })
    : [];
  const target = targets.length === 1 && targets[0];
  if (!key || !target || target.spec.value_unit) {
    if (declared)
      throw new KernelError([
        diagnostic(
          "CATALOG_INVALID",
          "",
          `历史单位「${id}」须对应一个尚未声明 value_unit 的主指标定义`,
          "请核对 primary_measure，原定义已声明单位时请移除重复登记",
        ),
      ]);
    return unit;
  }
  const { node, spec } = target;
  // Only a pre-unit immutable snapshot can have the old implicit percentage convention.
  if (!declared && spec.quantity !== "rate" && !("op" in spec && spec.op === "safe_ratio"))
    return unit;
  const legacy_unit = { key, unit: declared ?? "percent" };
  return {
    ...unit,
    nodes: unit.nodes.map((step) => (step === node ? { ...step, legacy_unit } : step)),
  };
}

/** Type checking and editing see the declared reading. Digests still see the original expression. */
export function withLegacyUnit(node: GraphNode): GraphNode {
  if (!node.legacy_unit) return node;
  const { key, unit: value_unit } = node.legacy_unit;
  if (node.op === "derive") {
    const columns = node.columns;
    return { ...node, columns: { ...columns, [key]: { ...columns[key]!, value_unit } } };
  }
  if (node.op === "aggregate" || node.op === "survey_summarize") {
    const measures = node.measures;
    return { ...node, measures: { ...measures, [key]: { ...measures[key]!, value_unit } } };
  }
  return node;
}

export interface RegressionAssertion {
  id: string;
  description: string;
  clock: ClockSpec;
  params?: Record<string, unknown>;
  row_where?: Record<string, Scalar>;
  column: string;
  expect: number;
  tolerance?: number;
}
export interface RowInvariant {
  id: string;
  description: string;
  clock: ClockSpec;
  params?: Record<string, unknown>;
  scope: "row";
  expr: Expr;
  /** Minimum rows required so empty results do not pass vacuously (default 1). */
  min_rows?: number;
}
export interface TableInvariant {
  id: string;
  description: string;
  clock: ClockSpec;
  params?: Record<string, unknown>;
  scope: "table";
  op: "row_count" | "sum" | "min" | "max";
  column?: string;
  expect?: number;
  min?: number;
  max?: number;
  tolerance?: number;
}
export type UnitInvariant = RowInvariant | TableInvariant;
export interface AnalysisUnit {
  id: string;
  title: string;
  description?: string;
  domain?: string;
  primary_measure?: string;
  version: string;
  status: TrustBadge;
  space: "personal" | "project" | "certified";
  params: ParamDef[];
  nodes: GraphNode[];
  output: string;
  lineage?: { parent_id: string; parent_version: string };
  assertions?: RegressionAssertion[];
  invariants?: UnitInvariant[];
}

const ident = IdentSchema;
const nodeId = z.string().regex(IDENT_RE);
const physicalType = z.enum([
  "utf8",
  "boolean",
  "date",
  "timestamp",
  "timestamptz",
  "int32",
  "int64",
  "float32",
  "float64",
  "decimal",
]);
const columnRef = z.string().regex(COLUMN_REF_RE);

export const ExprSchema: z.ZodType<Expr> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("lit"), value: scalar, scalar: scalarType.optional() }),
    z.strictObject({ kind: z.literal("col"), name: columnRef }),
    z.strictObject({ kind: z.literal("param"), name: ident }),
    z.strictObject({
      kind: z.literal("binary"),
      op: z.enum([
        "+",
        "-",
        "*",
        "/",
        "safe_div",
        "eq",
        "neq",
        "gt",
        "gte",
        "lt",
        "lte",
        "and",
        "or",
      ]),
      left: ExprSchema,
      right: ExprSchema,
    }),
    z.strictObject({
      kind: z.literal("unary"),
      op: z.enum(["not", "is_null", "is_not_null"]),
      arg: ExprSchema,
    }),
    z.strictObject({
      kind: z.literal("in_set"),
      arg: ExprSchema,
      values: z.array(ExprSchema).min(1),
    }),
    z.strictObject({ kind: z.literal("contains"), arg: ExprSchema, value: ExprSchema }),
    z.strictObject({
      kind: z.literal("case_when"),
      branches: z.array(z.strictObject({ when: ExprSchema, result: ExprSchema })).min(1),
      else: ExprSchema.optional(),
    }),
    z.strictObject({ kind: z.literal("coalesce"), args: z.array(ExprSchema).min(1) }),
    z.strictObject({
      kind: z.literal("date_diff"),
      unit: TimeUnitSchema,
      from: ExprSchema,
      to: ExprSchema,
    }),
    z.strictObject({
      kind: z.literal("date_trunc"),
      unit: CalendarGrainSchema,
      arg: ExprSchema,
    }),
    z.strictObject({
      kind: z.literal("extract"),
      part: z.enum(["year", "month"]),
      arg: ExprSchema,
    }),
    z.strictObject({ kind: z.literal("time_eval"), time: TimeExprSchema }),
  ]),
);

const measureLabel = MeasureLabelSchema.shape;
const leafMeasure = <Op extends string, Shape extends z.ZodRawShape>(op: Op, shape: Shape) =>
  z.strictObject({ op: z.literal(op), ...shape, where: ExprSchema.optional(), ...measureLabel });
export const SAFE_RATIO_WHERE =
  "safe_ratio 不接受 where：请把条件写在 numerator 和/或 denominator 上";

const MeasureSpecSchema: z.ZodType<MeasureSpec> = z.lazy(() =>
  z.discriminatedUnion("op", [
    leafMeasure("count", { column: columnRef.optional() }),
    ...(["count_distinct", "sum", "avg", "min", "max"] as const).map((op) =>
      leafMeasure(op, { column: columnRef }),
    ),
    leafMeasure("quantile", { column: columnRef, quantile: z.number().min(0).max(1) }),
    leafMeasure("corr", { column: columnRef, column_b: columnRef }),
    z.strictObject({
      op: z.literal("safe_ratio"),
      numerator: MeasureSpecSchema,
      denominator: MeasureSpecSchema,
      where: z.never({ error: SAFE_RATIO_WHERE }).optional(),
      ...measureLabel,
    }),
  ]),
);

export const ColumnSpecSchema: z.ZodType<ColumnSpec> = z
  .strictObject({
    hidden: z.boolean().optional(),
    groupable: z.boolean().optional(),
    display_order: z.number().optional(),
    scalar: scalarType,
    physical_type: physicalType.optional(),
    title: z.string().min(1),
    description: z.string().trim().min(1).optional(),
    identity: z
      .strictObject({
        entity: ident,
        class: z.enum(["entity_key", "reference_key", "anonymous_key"]),
        person_entity: z.boolean().optional(),
      })
      .optional(),
    pii: z.boolean().optional(),
    quantity: quantity.optional(),
    value_unit: ValueUnitSchema.optional(),
    ordered_values: z
      .array(z.string().min(1))
      .min(1)
      .refine((xs) => new Set(xs).size === xs.length, "ordered_values 不能包含重复值")
      .optional(),
    sensitivity: z.array(z.string().min(1)).optional(),
  })
  .refine((c) => !c.value_unit || c.scalar === "number", "value_unit 仅用于数值列")
  .refine(
    (c) => typeof c.value_unit !== "object" || !c.value_unit.scale,
    "源字段只声明原值单位，显示倍率 scale 请在指标上设置",
  )
  .refine((c) => !c.ordered_values || c.scalar === "string", "ordered_values 仅用于文本维度列");

const base = { id: nodeId, label: z.string().optional() };
const legacyUnit = z.strictObject({ key: ident, unit: ValueUnitSchema }).optional();
const derivedColumns = z.record(ident, z.strictObject({ expr: ExprSchema, ...measureLabel }));
const joinKeys = z.array(z.strictObject({ left: columnRef, right: columnRef }));
const GraphNodeSchema: z.ZodType<GraphNode> = z
  .discriminatedUnion("op", [
    z.strictObject({
      ...base,
      op: z.literal("scan"),
      source: ident,
      time: TimeBindingSchema,
      alias_org_context: z.string().min(1).optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("survey_summarize"),
      legacy_unit: legacyUnit,
      source: ident,
      time: TimeBindingSchema,
      where: ExprSchema.optional(),
      answer_derive: derivedColumns.optional(),
      group_by: z.array(columnRef),
      group_by_param: ident.optional(),
      measures: z.record(ident, MeasureSpecSchema),
      alias_org_context: z.string().min(1).optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("attach_survival"),
      input: nodeId,
      source: ident,
      time: TimeBindingSchema,
      entity_col: columnRef,
      extra_on: joinKeys.optional(),
      right_prefix: ident.optional(),
      horizon_guard: HorizonGuardSchema.optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("call"),
      unit_id: ident,
      version: z.string().min(1).optional(),
      args: z.record(
        ident,
        z.union([
          ExprSchema,
          TimeExprSchema,
          z.strictObject({
            kind: z.literal("dimensions"),
            columns: z
              .array(ident)
              .refine((xs) => new Set(xs).size === xs.length, "维度列表不能包含重复列名"),
          }),
        ]),
      ),
    }),
    z.strictObject({ ...base, op: z.literal("filter"), input: nodeId, predicate: ExprSchema }),
    z.strictObject({
      ...base,
      op: z.literal("select"),
      input: nodeId,
      columns: z.array(
        z.strictObject({
          column: columnRef,
          as: ident.optional(),
          title: z.string().optional(),
        }),
      ),
      columns_param: ident.optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("derive"),
      legacy_unit: legacyUnit,
      input: nodeId,
      columns: derivedColumns,
    }),
    z.strictObject({
      ...base,
      op: z.literal("dedupe"),
      input: nodeId,
      partition_by: z.array(columnRef).min(1),
      order_by: z.array(OrderSpecSchema),
      keep: z.enum(["first", "last"]),
    }),
    z.strictObject({
      ...base,
      op: z.literal("join"),
      left: nodeId,
      right: nodeId,
      join_type: z.enum(["inner", "left", "full", "semi", "anti"]),
      on: joinKeys,
      on_param: ident.optional(),
      right_prefix: ident.optional(),
      org_attribution: z
        .strictObject({
          mode: z.enum(["left", "right", "explicit"]),
          org_column: columnRef.optional(),
          context_label: z.string().min(1).optional(),
        })
        .optional(),
      horizon_guard: HorizonGuardSchema.optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("window"),
      input: nodeId,
      partition_by: z.array(columnRef),
      order_by: z.array(OrderSpecSchema),
      functions: z.record(ident, HybridWindowExprSchema),
    }),
    z.strictObject({
      ...base,
      op: z.literal("aggregate"),
      legacy_unit: legacyUnit,
      input: nodeId,
      group_by: z.array(columnRef),
      group_by_param: ident.optional(),
      measures: z.record(ident, MeasureSpecSchema),
    }),
    z.strictObject({
      ...base,
      op: z.literal("union"),
      inputs: z.array(nodeId).min(2),
      mode: z.enum(["all", "distinct"]),
    }),
    z.strictObject({
      ...base,
      op: z.literal("sort_limit"),
      input: nodeId,
      order_by: z.array(OrderSpecSchema).min(1),
      limit: z.number().int().min(1).max(1_000_000).optional(),
    }),
  ])
  .superRefine((node, ctx) => {
    if ("legacy_unit" in node && node.legacy_unit) {
      const columns = node.op === "derive" ? node.columns : node.measures;
      if (!Object.hasOwn(columns, node.legacy_unit.key))
        ctx.addIssue({
          code: "custom",
          path: ["legacy_unit"],
          message: "历史单位对应的主指标不存在",
        });
    }
    if (node.op === "select" && node.columns.length === 0 && node.columns_param === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["columns"],
        message: "select 至少需保留一列或引用 dimensions 参数",
      });
  });

export const RegressionAssertionSchema: z.ZodType<RegressionAssertion> = z.strictObject({
  id: ident,
  description: z.string().min(1),
  clock: ClockSpecSchema,
  params: z.record(z.string(), z.unknown()).optional(),
  row_where: z.record(z.string(), scalar).optional(),
  column: columnRef,
  expect: z.number(),
  tolerance: z.number().min(0).optional(),
});

function exprUsesParamOrTime(e: Expr): boolean {
  if (e.kind === "param" || e.kind === "time_eval") return true;
  return exprChildren(e).some(exprUsesParamOrTime);
}

const RowInvariantSchema = z.strictObject({
  id: ident,
  description: z.string().min(1),
  clock: ClockSpecSchema,
  params: z.record(z.string(), z.unknown()).optional(),
  scope: z.literal("row"),
  expr: ExprSchema.refine(
    (e) => !exprUsesParamOrTime(e),
    "行级不变量 expr 只能引用输出结果列与字面量，不能包含 param 或时间表达式",
  ),
  min_rows: z.number().int().min(0).optional(),
});

const TableInvariantSchema = z
  .strictObject({
    id: ident,
    description: z.string().min(1),
    clock: ClockSpecSchema,
    params: z.record(z.string(), z.unknown()).optional(),
    scope: z.literal("table"),
    op: z.enum(["row_count", "sum", "min", "max"]),
    column: columnRef.optional(),
    expect: z.number().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    tolerance: z.number().min(0).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.op === "row_count" && v.column !== undefined)
      ctx.addIssue({ code: "custom", path: ["column"], message: "row_count 不接受 column" });
    if (v.op !== "row_count" && v.column === undefined)
      ctx.addIssue({ code: "custom", path: ["column"], message: `${v.op} 必须指定 column` });
    if (v.expect === undefined && v.min === undefined && v.max === undefined)
      ctx.addIssue({ code: "custom", message: "表级不变量至少须声明 expect、min 或 max 之一" });
    if (v.expect !== undefined && (v.min !== undefined || v.max !== undefined))
      ctx.addIssue({ code: "custom", message: "expect 不能与 min / max 同时使用" });
    if (v.min !== undefined && v.max !== undefined && v.min > v.max)
      ctx.addIssue({ code: "custom", path: ["min"], message: "min 不能大于 max" });
  });

export const UnitInvariantSchema: z.ZodType<UnitInvariant> = z.discriminatedUnion("scope", [
  RowInvariantSchema,
  TableInvariantSchema,
]);

const AnalysisUnitSchema = z.strictObject({
  id: ident,
  title: z.string().min(1),
  description: z.string().optional(),
  domain: DomainSchema.optional(),
  primary_measure: ident.optional(),
  version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.\-+]*$/),
  status: TrustBadgeSchema,
  space: z.enum(["personal", "project", "certified"]),
  params: z.array(ParamDefSchema),
  nodes: z.array(GraphNodeSchema).min(1),
  output: nodeId,
  lineage: z.strictObject({ parent_id: ident, parent_version: z.string().min(1) }).optional(),
  assertions: z.array(RegressionAssertionSchema).optional(),
  invariants: z.array(UnitInvariantSchema).optional(),
});

export function nodeInputs(node: GraphNode): string[] {
  switch (node.op) {
    case "scan":
    case "survey_summarize":
    case "call":
      return [];
    case "join":
      return [node.left, node.right];
    case "union":
      return node.inputs;
    default:
      return [node.input];
  }
}

/** Primary data input: the relation whose rows a node refines (left side for joins). */
export function primaryInput(node: GraphNode): string | undefined {
  if (node.op === "join") return node.left;
  if (node.op === "union") return node.inputs[0];
  if (node.op === "scan" || node.op === "survey_summarize" || node.op === "call") return undefined;
  return node.input;
}

/** Catalog source read directly by a root node. */
export function rootSource(node: GraphNode): string | undefined {
  return node.op === "scan" || node.op === "survey_summarize" ? node.source : undefined;
}

function graphError(message: string, node_id = ""): KernelDiagnostic {
  return diagnostic("GRAPH_INVALID", node_id, message, "请按 IR 规范修正分析图结构后重试");
}

/** Returns nodes in dependency order; reports duplicates, dangling references and cycles. */
export function topoSort(unit: AnalysisUnit): {
  order: GraphNode[];
  diagnostics: KernelDiagnostic[];
} {
  const diagnostics: KernelDiagnostic[] = [];
  const byId = new Map<string, GraphNode>();
  for (const node of unit.nodes) {
    if (byId.has(node.id)) diagnostics.push(graphError(`节点 ID「${node.id}」重复`, node.id));
    byId.set(node.id, node);
  }
  for (const node of unit.nodes)
    for (const input of nodeInputs(node))
      if (!byId.has(input))
        diagnostics.push(graphError(`节点「${node.id}」引用了不存在的节点「${input}」`, node.id));
  if (!byId.has(unit.output))
    diagnostics.push(graphError(`输出节点「${unit.output}」不存在`, unit.output));
  if (diagnostics.length) return { order: [], diagnostics };
  const order: GraphNode[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (id: string): boolean => {
    const s = state.get(id);
    if (s === "done") return true;
    if (s === "visiting") {
      diagnostics.push(graphError(`分析图在节点「${id}」处存在环`, id));
      return false;
    }
    state.set(id, "visiting");
    const node = byId.get(id)!;
    for (const input of nodeInputs(node)) if (!visit(input)) return false;
    state.set(id, "done");
    order.push(node);
    return true;
  };
  for (const node of unit.nodes) if (!visit(node.id)) break;
  return { order, diagnostics };
}

export function validateUnit(
  input: unknown,
): { ok: true; unit: AnalysisUnit } | { ok: false; diagnostics: KernelDiagnostic[] } {
  const parsed = AnalysisUnitSchema.safeParse(input);
  if (!parsed.success)
    return {
      ok: false,
      diagnostics: parsed.error.issues.map((issue) =>
        graphError(`IR 字段「${issue.path.join(".") || "(root)"}」不合法：${issue.message}`),
      ),
    };
  const { diagnostics } = topoSort(parsed.data);
  return diagnostics.length ? { ok: false, diagnostics } : { ok: true, unit: parsed.data };
}

export function parseUnit(input: unknown): AnalysisUnit {
  const result = validateUnit(input);
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result.unit;
}

export function exprChildren(e: Expr): Expr[] {
  switch (e.kind) {
    case "binary":
      return [e.left, e.right];
    case "unary":
    case "date_trunc":
    case "extract":
      return [e.arg];
    case "in_set":
      return [e.arg, ...e.values];
    case "contains":
      return [e.arg, e.value];
    case "case_when":
      return [...e.branches.flatMap((b) => [b.when, b.result]), ...(e.else ? [e.else] : [])];
    case "coalesce":
      return e.args;
    case "date_diff":
      return [e.from, e.to];
    default:
      return [];
  }
}

export function exprColumns(expr: Expr): string[] {
  if (expr.kind === "col") return [expr.name];
  if (expr.kind !== "time_eval") return exprChildren(expr).flatMap(exprColumns);
  let t: TimeExpr = expr.time;
  while ("of" in t) t = t.of;
  return t.kind === "event_col" ? [t.column] : [];
}

export type ExprType = ScalarType | "null";

export function sameFamily(a: ExprType, b: ExprType): boolean {
  if (a === "null" || b === "null" || a === b) return true;
  return isDate(a) && isDate(b);
}

/**
 * A literal as its text reads: a calendar day is a date and a day with a time a timestamp, unless
 * it is compared with a `string` value.
 */
export function literal(value: Scalar, against?: ScalarType): Extract<Expr, { kind: "lit" }> {
  if (typeof value !== "string" || !isValidIsoDate(value)) return { kind: "lit", value };
  const scalar = ISO_DATE_RE.test(value) ? "date" : "timestamp";
  return { kind: "lit", value, scalar: against === "string" ? against : scalar };
}

/** String literal formatted as a valid calendar ISO date/timestamp; string columns never qualify. */
export function isDateLiteral(e: Expr): boolean {
  return e.kind === "lit" && typeof e.value === "string" && isValidIsoDate(e.value);
}

function paramScalar(def: ParamDef): ScalarType {
  if (def.type === "string" || def.type === "string_list") return "string";
  if (def.type === "number" || def.type === "number_list" || def.type === "year") return "number";
  return def.type === "boolean" ? "boolean" : "date";
}

export const ARITHMETIC = new Set(["+", "-", "*", "/", "safe_div"]);

/** Static scalar of an expression; shared with the compiler to place date casts. */
export function exprScalar(
  e: Expr,
  columns: (name: string) => ScalarType | undefined,
  params: Map<string, ParamDef>,
): ExprType {
  switch (e.kind) {
    case "lit":
      if (e.value === null) return "null";
      return e.scalar ?? (typeof e.value as "string" | "number" | "boolean");
    case "col":
      return columns(e.name) ?? "null";
    case "param": {
      const def = params.get(e.name);
      return def && def.type !== "dimensions" ? paramScalar(def) : "null";
    }
    case "binary":
      return ARITHMETIC.has(e.op) ? "number" : "boolean";
    case "unary":
    case "in_set":
    case "contains":
      return "boolean";
    case "case_when":
    case "coalesce": {
      const types = valueBranches(e).map((b) => exprScalar(b, columns, params));
      return types.find((t) => isDate(t)) ?? types.find((t) => t !== "null") ?? "null";
    }
    case "date_diff":
    case "extract":
      return "number";
    case "date_trunc":
    case "time_eval":
      return "date";
  }
}

const ORDER_OPS = new Set<BinaryOp>(["gt", "gte", "lt", "lte"]);

/**
 * The declared order a `<` / `<=` / `>` / `>=` comparison follows: that of a side which is itself a
 * column with `ordered_values`. The checker admits only a column of the same order, or one of its
 * values, on the other side.
 */
export function orderDomain(
  e: Extract<Expr, { kind: "binary" }>,
  ordered: (name: string) => string[] | undefined,
): string[] | undefined {
  if (!ORDER_OPS.has(e.op)) return undefined;
  const of = (x: Expr) => (x.kind === "col" ? ordered(x.name) : undefined);
  return of(e.left) ?? of(e.right);
}

/** Result branches of a `case_when` (including `else`) or the arguments of a `coalesce`. */
export function valueBranches(e: Extract<Expr, { kind: "case_when" | "coalesce" }>): Expr[] {
  if (e.kind === "coalesce") return e.args;
  return [...e.branches.map((b) => b.result), ...(e.else ? [e.else] : [])];
}

/** Columns whose values flow into an expression's result; predicates and comparisons cut the flow. */
export function valueRefs(e: Expr): string[] {
  switch (e.kind) {
    case "col":
      return [e.name];
    case "binary":
      return ARITHMETIC.has(e.op) ? [...valueRefs(e.left), ...valueRefs(e.right)] : [];
    case "case_when":
    case "coalesce":
      return valueBranches(e).flatMap(valueRefs);
    case "date_diff":
      return [...valueRefs(e.from), ...valueRefs(e.to)];
    case "date_trunc":
    case "extract":
      return valueRefs(e.arg);
    default:
      return [];
  }
}

export const isDate = (t: ExprType) => t === "date" || t === "timestamp";

function mapParamRefs(
  node: GraphNode,
  onExpr: (name: string) => Expr,
  onTime: (name: string) => TimeExpr,
  onList?: (name: string) => Expr[] | undefined,
): GraphNode {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v));
    if (!isRecord(value)) return value;
    if (value.kind === "param" && typeof value.name === "string") return onExpr(value.name);
    if (value.kind === "param_ref" && typeof value.param === "string") return onTime(value.param);
    if (value.kind === "in_set" && Array.isArray(value.values)) {
      return {
        ...value,
        arg: walk(value.arg),
        values: value.values.flatMap((v) => {
          if (isRecord(v) && v.kind === "param" && typeof v.name === "string") {
            const expanded = onList?.(v.name);
            if (expanded) return expanded;
          }
          return [walk(v)];
        }),
      };
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v)]));
  };
  return walk(node) as GraphNode;
}

export function renameNodeRefs(
  node: GraphNode,
  rename: (id: string) => string,
  renameSelf = true,
): GraphNode {
  const n = { ...node, id: renameSelf ? rename(node.id) : node.id } as GraphNode;
  switch (n.op) {
    case "scan":
    case "survey_summarize":
    case "call":
      return n;
    case "join":
      return { ...n, left: rename(n.left), right: rename(n.right) };
    case "union":
      return { ...n, inputs: n.inputs.map(rename) };
    default:
      return { ...n, input: rename(n.input) };
  }
}

const TIME_PARAM_TYPES = new Set<ParamType>(["date", "month", "year"]);

/** A call argument in both slot forms; a `year` is a number in `Expr` slots, as when run standalone. */
interface BoundArg {
  expr: Expr;
  time?: TimeExpr;
}

function literalTime(value: Scalar, def: ParamDef): TimeExpr | undefined {
  if (def.type === "year" && typeof value === "number") return { kind: "literal_year", value };
  if (def.type === "month" && typeof value === "string") return { kind: "literal_month", value };
  if (def.type === "date" && typeof value === "string") return { kind: "literal_date", value };
  return undefined;
}

function bindArg(arg: Expr | TimeExpr, def: ParamDef): BoundArg {
  if (arg.kind === "param") return { expr: arg, time: { kind: "param_ref", param: arg.name } };
  if (arg.kind === "lit") {
    const time = literalTime(arg.value, def);
    if (time && (def.type === "month" || def.type === "date"))
      return { expr: { kind: "time_eval", time }, time };
    return { expr: arg, time };
  }
  const asExpr = ExprSchema.safeParse(arg);
  if (asExpr.success && asExpr.data.kind !== "time_eval") return { expr: asExpr.data };
  const time =
    asExpr.success && asExpr.data.kind === "time_eval" ? asExpr.data.time : (arg as TimeExpr);
  if (time.kind === "param_ref") return { expr: { kind: "param", name: time.param }, time };
  if (def.type === "year" && time.kind === "literal_year")
    return { expr: { kind: "lit", value: time.value }, time };
  return { expr: { kind: "time_eval", time }, time };
}

function defaultArg(def: ParamDef): BoundArg | undefined {
  if (def.default === undefined || Array.isArray(def.default)) return undefined;
  const value = def.default as Scalar;
  if (TIME_PARAM_TYPES.has(def.type) && !literalTime(value, def)) return undefined;
  return bindArg({ kind: "lit", value }, def);
}

export function validDimensions(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((v) => typeof v === "string" && IDENT_RE.test(v)) &&
    new Set(value).size === value.length
  );
}

function dedupeJoinKeys(keys: JoinKeyPair[]): JoinKeyPair[] {
  const seen = new Set<string>();
  return keys.filter((p) => {
    const k = `${p.left}=${p.right}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Instantiates a callee's nodes under `prefix`, binding the call arguments to the callee params.
 * The callee output keeps `outputId` so existing consumers of the call node stay wired.
 */
export function instantiateCall(
  call: CallNode,
  callee: AnalysisUnit,
  outputId: string,
  prefix = `${call.id}__`,
): { nodes: GraphNode[]; diagnostics: KernelDiagnostic[] } {
  const diagnostics: KernelDiagnostic[] = [];
  const defs = new Map(callee.params.map((p) => [p.name, p]));
  for (const name of Object.keys(call.args))
    if (!defs.has(name))
      diagnostics.push(
        diagnostic(
          "REFERENCE_UNKNOWN",
          call.id,
          `被调用单元「${callee.title}」没有参数「${name}」`,
          `可用参数：${[...defs.keys()].join("、") || "（无）"}`,
        ),
      );
  const bound = new Map<string, BoundArg>();
  const listForwards = new Map<string, string>();
  const listDefaults = new Map<string, Expr[]>();
  const dimForwards = new Map<string, string>();
  const dimLiterals = new Map<string, string[]>();
  for (const def of callee.params) {
    const arg = own(call.args, def.name);
    if (def.type === "dimensions") {
      if (arg) {
        if (arg.kind === "param") dimForwards.set(def.name, arg.name);
        else if (arg.kind === "dimensions" && validDimensions(arg.columns))
          dimLiterals.set(def.name, arg.columns);
        else
          diagnostics.push(
            diagnostic(
              "PARAM_INVALID",
              call.id,
              `维度列表参数「${def.name}」只能传入列名数组或转发调用方的 dimensions 参数`,
              '例如传入 ["dimension_key"]、[] 或 "param(group_by)"',
            ),
          );
      } else if (validDimensions(def.default)) {
        dimLiterals.set(def.name, def.default);
      }
      continue;
    }
    if (def.type === "string_list" || def.type === "number_list") {
      if (arg) {
        if (arg.kind === "param") listForwards.set(def.name, arg.name);
        else
          diagnostics.push(
            diagnostic(
              "PARAM_INVALID",
              call.id,
              `列表参数「${def.name}」只能转发调用方的同类参数`,
              "请在调用方声明列表参数并以 param 引用传入",
            ),
          );
      } else if (Array.isArray(def.default) && def.default.length) {
        listDefaults.set(
          def.name,
          (def.default as Scalar[]).map((value) => ({ kind: "lit", value })),
        );
      }
      continue;
    }
    if (arg && arg.kind === "dimensions") {
      diagnostics.push(
        diagnostic(
          "PARAM_INVALID",
          call.id,
          `参数「${def.name}」类型为 ${def.type}，不能传入维度列表`,
          "请按参数类型传值",
        ),
      );
      continue;
    }
    const value = arg ? bindArg(arg, def) : defaultArg(def);
    if (value) bound.set(def.name, value);
  }
  const mapExprParam = (name: string): Expr => {
    const forward = listForwards.get(name);
    if (forward) return { kind: "param", name: forward };
    const arg = bound.get(name);
    if (arg) return arg.expr;
    diagnostics.push(missingArg(call, callee, name));
    return { kind: "param", name: `${prefix}${name}` };
  };
  const mapTimeParam = (name: string): TimeExpr => {
    const time = bound.get(name)?.time;
    if (time) return time;
    diagnostics.push(missingArg(call, callee, name));
    return { kind: "param_ref", param: `${prefix}${name}` };
  };
  const rename = (id: string) => (id === callee.output ? outputId : `${prefix}${id}`);
  const nodes = callee.nodes.map((node) => {
    let mapped: GraphNode;
    if (node.op === "call") {
      const args: Record<string, CallArg> = {};
      for (const [k, v] of Object.entries(node.args)) {
        if (v.kind === "dimensions") {
          args[k] = v;
        } else if (v.kind === "param" && defs.get(v.name)?.type === "dimensions") {
          const dimFwd = dimForwards.get(v.name);
          const dimLit = dimLiterals.get(v.name);
          if (dimFwd) args[k] = { kind: "param", name: dimFwd };
          else if (dimLit) args[k] = { kind: "dimensions", columns: dimLit };
          else {
            diagnostics.push(missingArg(call, callee, v.name));
            args[k] = { kind: "param", name: `${prefix}${v.name}` };
          }
        } else {
          const single = mapParamRefs(
            { id: node.id, op: "call", unit_id: node.unit_id, args: { [k]: v } },
            mapExprParam,
            mapTimeParam,
            (name) => listDefaults.get(name),
          ) as CallNode;
          args[k] = single.args[k]!;
        }
      }
      mapped = { ...node, args };
    } else {
      let dimBound: GraphNode = node;
      if ((node.op === "aggregate" || node.op === "survey_summarize") && node.group_by_param) {
        const name = node.group_by_param;
        const forward = dimForwards.get(name);
        const cols = dimLiterals.get(name);
        if (forward) dimBound = { ...node, group_by_param: forward };
        else if (cols) {
          const { group_by_param: _, ...rest } = node;
          dimBound = { ...rest, group_by: [...new Set([...cols, ...node.group_by])] };
        } else {
          diagnostics.push(missingArg(call, callee, name));
          dimBound = { ...node, group_by_param: `${prefix}${name}` };
        }
      } else if (node.op === "join" && node.on_param) {
        const name = node.on_param;
        const forward = dimForwards.get(name);
        const cols = dimLiterals.get(name);
        if (forward) dimBound = { ...node, on_param: forward };
        else if (cols) {
          const { on_param: _, ...rest } = node;
          dimBound = {
            ...rest,
            on: dedupeJoinKeys([...cols.map((c) => ({ left: c, right: c })), ...node.on]),
          };
        } else {
          diagnostics.push(missingArg(call, callee, name));
          dimBound = { ...node, on_param: `${prefix}${name}` };
        }
      } else if (node.op === "select" && node.columns_param) {
        const name = node.columns_param;
        const forward = dimForwards.get(name);
        const cols = dimLiterals.get(name);
        if (forward) dimBound = { ...node, columns_param: forward };
        else if (cols) {
          const { columns_param: _, ...rest } = node;
          const staticPassthrough = new Set(
            node.columns
              .filter((item) => item.as === undefined || item.as === item.column)
              .map((item) => item.column),
          );
          const dynamicItems: SelectItem[] = [];
          for (const c of cols)
            if (!staticPassthrough.has(c) && !dynamicItems.some((item) => item.column === c))
              dynamicItems.push({ column: c });
          dimBound = { ...rest, columns: [...dynamicItems, ...node.columns] };
        } else {
          diagnostics.push(missingArg(call, callee, name));
          dimBound = { ...node, columns_param: `${prefix}${name}` };
        }
      }
      mapped = mapParamRefs(dimBound, mapExprParam, mapTimeParam, (name) => listDefaults.get(name));
    }
    return renameNodeRefs(mapped, rename);
  });
  return { nodes, diagnostics: dedupeDiagnostics(diagnostics) };
}

function missingArg(call: CallNode, callee: AnalysisUnit, name: string): KernelDiagnostic {
  return diagnostic(
    "PARAM_INVALID",
    call.id,
    `调用「${callee.title}」时参数「${name}」缺失或类型不匹配`,
    `请在 args 中为「${name}」传入合法值`,
  );
}

export function dedupeDiagnostics(list: KernelDiagnostic[]): KernelDiagnostic[] {
  const seen = new Set<string>();
  return list.filter((d) => {
    const key = `${d.code}|${d.node_id}|${d.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Resolves callee units for `call` nodes; implemented by `UnitRegistry`. */
export interface UnitResolver {
  resolve(unitId: string, version?: string): AnalysisUnit | undefined;
}
