import { z } from "zod";
import {
  ClockSpecSchema,
  HorizonGuardSchema,
  TimeBindingSchema,
  TimeExprSchema,
  type ClockSpec,
  type HorizonGuard,
  type TimeBinding,
  type TimeExpr,
  type TimeUnit,
} from "./temporal.ts";
import {
  diagnostic,
  KernelError,
  own,
  type KernelDiagnostic,
  type PhysicalScalarType,
  type QuantityKind,
  type Scalar,
  type ScalarType,
} from "./types.ts";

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
export type UnaryOp = "not" | "is_null" | "is_not_null";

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
  | { kind: "date_trunc"; unit: "month" | "year"; arg: Expr }
  | { kind: "extract"; part: "year" | "month"; arg: Expr }
  | { kind: "time_eval"; time: TimeExpr };

export interface OrderSpec {
  column: string;
  direction: "asc" | "desc";
}
export interface JoinKeyPair {
  left: string;
  right: string;
}
export type WindowFn =
  | "row_number"
  | "rank"
  | "dense_rank"
  | "lag"
  | "lead"
  | "first_value"
  | "last_value"
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "count";
export interface WindowExpr {
  fn: WindowFn;
  column?: string;
  offset?: number;
  /** `running` accumulates up to the current row; `partition` spans the whole partition. */
  frame?: "running" | "partition";
  title?: string;
  quantity?: QuantityKind;
}
interface MeasureLabel {
  title?: string;
  quantity?: QuantityKind;
}
export type LeafMeasure = MeasureLabel & { where?: Expr } & (
    | { op: "count"; column?: string }
    | { op: "count_distinct" | "sum" | "avg" | "min" | "max"; column: string }
    | { op: "quantile"; column: string; quantile: number }
    | { op: "corr"; column: string; column_b: string }
  );
/** `safe_ratio` re-derives a rate from two measures; row conditions belong on its parts. */
export type RatioMeasure = MeasureLabel & {
  op: "safe_ratio";
  numerator: MeasureSpec;
  denominator: MeasureSpec;
};
export type MeasureSpec = LeafMeasure | RatioMeasure;
export type MeasureOp = MeasureSpec["op"];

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

export interface OrgAttribution {
  mode: "left" | "right" | "explicit";
  org_column?: string;
  context_label?: string;
}
export interface ColumnSpec {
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
  ordered_values?: string[];
  sensitivity?: string[];
}

interface NodeBase {
  id: string;
  label?: string;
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
export interface DerivedColumn {
  expr: Expr;
  title?: string;
  quantity?: QuantityKind;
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
export interface TransformPluginNode extends NodeBase {
  op: "transform_plugin";
  input: string;
  plugin_id: string;
  config?: Record<string, unknown>;
  output_schema: Record<string, ColumnSpec>;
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
  | TransformPluginNode
  | SurveySummarizeNode
  | AttachSurvivalNode;
export type GraphOp = GraphNode["op"];

export type ParamType =
  | "string"
  | "number"
  | "boolean"
  | "date"
  | "month"
  | "year"
  | "string_list"
  | "number_list"
  | "dimensions";
export interface ParamDef {
  name: string;
  type: ParamType;
  title: string;
  default?: unknown;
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
  status: "draft" | "derived" | "certified";
  space: "personal" | "project" | "certified";
  params: ParamDef[];
  nodes: GraphNode[];
  output: string;
  lineage?: { parent_id: string; parent_version: string; patch_summary?: string[] };
  assertions?: RegressionAssertion[];
  invariants?: UnitInvariant[];
}

export const IDENT_RE = /^[a-z][a-z0-9_]*$/;
const ident = z.string().regex(IDENT_RE, "必须为小写 ASCII snake_case 标识符");
/** Double-underscore names are reserved for kernel-internal columns and namespaced node ids. */
export const USER_IDENT_RE = IDENT_RE;
const userIdent = ident;
const nodeId = z.string().regex(IDENT_RE);
const quantity = z.enum(["stock", "flow", "rate", "duration", "ordinal", "attribute"]);
const scalarType = z.enum(["string", "number", "boolean", "date", "timestamp"]);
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
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const columnRef = z.string().regex(/^[a-z_][a-z0-9_]*$/);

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
      unit: z.enum(["day", "month", "year"]),
      from: ExprSchema,
      to: ExprSchema,
    }),
    z.strictObject({
      kind: z.literal("date_trunc"),
      unit: z.enum(["month", "year"]),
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

export const OrderSpecSchema = z.strictObject({
  column: columnRef,
  direction: z.enum(["asc", "desc"]),
});

const measureLabel = { title: z.string().optional(), quantity: quantity.optional() };
const leafMeasure = <Op extends string, Shape extends z.ZodRawShape>(op: Op, shape: Shape) =>
  z.strictObject({ op: z.literal(op), ...shape, where: ExprSchema.optional(), ...measureLabel });
export const SAFE_RATIO_WHERE =
  "safe_ratio 不接受 where：请把条件写在 numerator 和/或 denominator 上";

export const MeasureSpecSchema: z.ZodType<MeasureSpec> = z.lazy(() =>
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
    ordered_values: z
      .array(z.string().min(1))
      .min(1)
      .refine((xs) => new Set(xs).size === xs.length, "ordered_values 不能包含重复值")
      .optional(),
    sensitivity: z.array(z.string().min(1)).optional(),
  })
  .refine((c) => !c.ordered_values || c.scalar === "string", "ordered_values 仅用于文本维度列");

const base = { id: nodeId, label: z.string().optional() };
const derivedColumns = z.record(
  userIdent,
  z.strictObject({ expr: ExprSchema, title: z.string().optional(), quantity: quantity.optional() }),
);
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
      source: ident,
      time: TimeBindingSchema,
      where: ExprSchema.optional(),
      answer_derive: derivedColumns.optional(),
      group_by: z.array(columnRef),
      group_by_param: ident.optional(),
      measures: z.record(userIdent, MeasureSpecSchema),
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
      right_prefix: userIdent.optional(),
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
              .array(userIdent)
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
          as: userIdent.optional(),
          title: z.string().optional(),
        }),
      ),
      columns_param: ident.optional(),
    }),
    z.strictObject({
      ...base,
      op: z.literal("derive"),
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
      right_prefix: userIdent.optional(),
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
      functions: z.record(
        userIdent,
        z.strictObject({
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
          column: columnRef.optional(),
          offset: z.number().int().min(1).max(1000).optional(),
          frame: z.enum(["running", "partition"]).optional(),
          title: z.string().optional(),
          quantity: quantity.optional(),
        }),
      ),
    }),
    z.strictObject({
      ...base,
      op: z.literal("aggregate"),
      input: nodeId,
      group_by: z.array(columnRef),
      group_by_param: ident.optional(),
      measures: z.record(userIdent, MeasureSpecSchema),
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
    z.strictObject({
      ...base,
      op: z.literal("transform_plugin"),
      input: nodeId,
      plugin_id: z.string().regex(/^[a-z][a-z0-9_.-]*$/),
      config: z.record(z.string(), z.unknown()).optional(),
      output_schema: z.record(userIdent, ColumnSpecSchema),
    }),
  ])
  .superRefine((node, ctx) => {
    if (node.op === "select" && node.columns.length === 0 && node.columns_param === undefined)
      ctx.addIssue({
        code: "custom",
        path: ["columns"],
        message: "select 至少需保留一列或引用 dimensions 参数",
      });
  });

export const ParamDefSchema: z.ZodType<ParamDef> = z.strictObject({
  name: ident,
  type: z.enum([
    "string",
    "number",
    "boolean",
    "date",
    "month",
    "year",
    "string_list",
    "number_list",
    "dimensions",
  ]),
  title: z.string().min(1),
  default: z.unknown().optional(),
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

const TableInvariantSchema = z.strictObject({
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
});

export const UnitInvariantSchema: z.ZodType<UnitInvariant> = z
  .discriminatedUnion("scope", [RowInvariantSchema, TableInvariantSchema])
  .superRefine((v, ctx) => {
    if (v.scope !== "table") return;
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

export const DomainSchema = z.string().trim().min(1).max(60);

export const AnalysisUnitSchema: z.ZodType<AnalysisUnit> = z.strictObject({
  id: ident,
  title: z.string().min(1),
  description: z.string().optional(),
  domain: DomainSchema.optional(),
  primary_measure: userIdent.optional(),
  version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.\-+]*$/),
  status: z.enum(["draft", "derived", "certified"]),
  space: z.enum(["personal", "project", "certified"]),
  params: z.array(ParamDefSchema),
  nodes: z.array(GraphNodeSchema).min(1),
  output: nodeId,
  lineage: z
    .strictObject({
      parent_id: ident,
      parent_version: z.string().min(1),
      patch_summary: z.array(z.string()).optional(),
    })
    .optional(),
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

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?)?$/;

/** True when `s` is a valid calendar ISO date or timestamp (rejects e.g. `2026-02-31`). */
export function isValidIsoDate(s: string): boolean {
  const m = ISO_DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d)
    return false;
  if (m[4] !== undefined) {
    const [hh, mm, ss] = [Number(m[4]), Number(m[5]), Number(m[6])];
    if (hh > 23 || mm > 59 || ss > 59) return false;
  }
  return true;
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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Deep-maps every `param` expression and `param_ref` time expression inside a node. Plugin
 * `config` is opaque host data and is never rewritten.
 */
export function mapParamRefs(
  node: GraphNode,
  onExpr: (name: string) => Expr,
  onTime: (name: string) => TimeExpr,
  onList?: (name: string) => Expr[] | undefined,
): GraphNode {
  const walk = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v));
    if (!isRecord(value) || key === "config") return value;
    if (value.kind === "param" && typeof value.name === "string") return onExpr(value.name);
    if (value.kind === "param_ref" && typeof value.param === "string") return onTime(value.param);
    if (value.kind === "in_set" && Array.isArray(value.values)) {
      return {
        ...value,
        arg: walk(value.arg, "arg"),
        values: value.values.flatMap((v) => {
          if (isRecord(v) && v.kind === "param" && typeof v.name === "string") {
            const expanded = onList?.(v.name);
            if (expanded) return expanded;
          }
          return [walk(v)];
        }),
      };
    }
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]));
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

function validDimensions(value: unknown): value is string[] {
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
          `被调用单元《${callee.title}》没有参数「${name}」`,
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
              '例如传入 ["organization_name"]、[] 或 "param(group_by)"',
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
    `调用《${callee.title}》时参数「${name}」缺失或类型不匹配`,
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
