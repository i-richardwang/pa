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
  type KernelDiagnostic,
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
export type MeasureOp =
  | "count"
  | "count_distinct"
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "quantile"
  | "corr"
  | "safe_ratio";
export interface MeasureSpec {
  op: MeasureOp;
  column?: string;
  column_b?: string;
  quantile?: number;
  where?: Expr;
  numerator?: MeasureSpec;
  denominator?: MeasureSpec;
  title?: string;
  quantity?: QuantityKind;
}
export interface OrgAttribution {
  mode: "left" | "right" | "explicit";
  org_column?: string;
  context_label?: string;
}
export interface ColumnSpec {
  scalar: ScalarType;
  title: string;
  identity?: { entity: string; class: "entity_key" | "anonymous_key"; person_entity?: boolean };
  pii?: boolean;
  quantity?: QuantityKind;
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
export interface CallNode extends NodeBase {
  op: "call";
  unit_id: string;
  version?: string;
  args: Record<string, Expr | TimeExpr>;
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
  join_type: "inner" | "left" | "semi" | "anti";
  on: JoinKeyPair[];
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
  | "number_list";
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
export interface AnalysisUnit {
  id: string;
  title: string;
  description?: string;
  version: string;
  status: "draft" | "derived" | "certified";
  space: "personal" | "project" | "certified";
  params: ParamDef[];
  nodes: GraphNode[];
  output: string;
  lineage?: { parent_id: string; parent_version: string; patch_summary?: string[] };
  assertions?: RegressionAssertion[];
}

export const IDENT_RE = /^[a-z][a-z0-9_]*$/;
const ident = z.string().regex(IDENT_RE, "必须为小写 ASCII snake_case 标识符");
/** Double-underscore names are reserved for kernel-internal columns and namespaced node ids. */
const userIdent = ident.refine((s) => !s.startsWith("__"), "双下划线前缀为内核保留");
const nodeId = z.string().regex(/^[a-z][a-z0-9_]*$/);
const quantity = z.enum(["stock", "flow", "rate", "duration", "attribute"]);
const scalarType = z.enum(["string", "number", "boolean", "date", "timestamp"]);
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

const orderSpec = z.strictObject({ column: columnRef, direction: z.enum(["asc", "desc"]) });

export const MeasureSpecSchema: z.ZodType<MeasureSpec> = z.lazy(() =>
  z.strictObject({
    op: z.enum([
      "count",
      "count_distinct",
      "sum",
      "avg",
      "min",
      "max",
      "quantile",
      "corr",
      "safe_ratio",
    ]),
    column: columnRef.optional(),
    column_b: columnRef.optional(),
    quantile: z.number().min(0).max(1).optional(),
    where: ExprSchema.optional(),
    numerator: MeasureSpecSchema.optional(),
    denominator: MeasureSpecSchema.optional(),
    title: z.string().optional(),
    quantity: quantity.optional(),
  }),
);

export const ColumnSpecSchema: z.ZodType<ColumnSpec> = z.strictObject({
  scalar: scalarType,
  title: z.string().min(1),
  identity: z
    .strictObject({
      entity: ident,
      class: z.enum(["entity_key", "anonymous_key"]),
      person_entity: z.boolean().optional(),
    })
    .optional(),
  pii: z.boolean().optional(),
  quantity: quantity.optional(),
  sensitivity: z.array(z.string().min(1)).optional(),
});

const base = { id: nodeId, label: z.string().optional() };
const derivedColumns = z.record(
  userIdent,
  z.strictObject({ expr: ExprSchema, title: z.string().optional(), quantity: quantity.optional() }),
);
const joinKeys = z.array(z.strictObject({ left: columnRef, right: columnRef }));
const GraphNodeSchema: z.ZodType<GraphNode> = z.discriminatedUnion("op", [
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
    args: z.record(ident, z.union([ExprSchema, TimeExprSchema])),
  }),
  z.strictObject({ ...base, op: z.literal("filter"), input: nodeId, predicate: ExprSchema }),
  z.strictObject({
    ...base,
    op: z.literal("select"),
    input: nodeId,
    columns: z
      .array(
        z.strictObject({
          column: columnRef,
          as: userIdent.optional(),
          title: z.string().optional(),
        }),
      )
      .min(1),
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
    order_by: z.array(orderSpec),
    keep: z.enum(["first", "last"]),
  }),
  z.strictObject({
    ...base,
    op: z.literal("join"),
    left: nodeId,
    right: nodeId,
    join_type: z.enum(["inner", "left", "semi", "anti"]),
    on: joinKeys,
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
    order_by: z.array(orderSpec),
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
    order_by: z.array(orderSpec).min(1),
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
]);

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
  ]),
  title: z.string().min(1),
  default: z.unknown().optional(),
});

const RegressionAssertionSchema: z.ZodType<RegressionAssertion> = z.strictObject({
  id: ident,
  description: z.string().min(1),
  clock: ClockSpecSchema,
  params: z.record(z.string(), z.unknown()).optional(),
  row_where: z.record(z.string(), scalar).optional(),
  column: columnRef,
  expect: z.number(),
  tolerance: z.number().min(0).optional(),
});

export const AnalysisUnitSchema: z.ZodType<AnalysisUnit> = z.strictObject({
  id: ident,
  title: z.string().min(1),
  description: z.string().optional(),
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
  const temporal = new Set<ExprType>(["date", "timestamp", "string"]);
  return temporal.has(a) && temporal.has(b);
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
      return def ? paramScalar(def) : "null";
    }
    case "binary":
      return ARITHMETIC.has(e.op) ? "number" : "boolean";
    case "unary":
    case "in_set":
    case "contains":
      return "boolean";
    case "case_when":
      return exprScalar(e.branches[0]!.result, columns, params);
    case "coalesce":
      return exprScalar(e.args[0]!, columns, params);
    case "date_diff":
    case "extract":
      return "number";
    case "date_trunc":
    case "time_eval":
      return "date";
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
): GraphNode {
  const walk = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((v) => walk(v));
    if (!isRecord(value) || key === "config") return value;
    if (value.kind === "param" && typeof value.name === "string") return onExpr(value.name);
    if (value.kind === "param_ref" && typeof value.param === "string") return onTime(value.param);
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

function argAsTime(arg: Expr | TimeExpr, def: ParamDef): TimeExpr | undefined {
  if (arg.kind === "param") return { kind: "param_ref", param: arg.name };
  if (arg.kind === "time_eval") return arg.time;
  if (arg.kind === "lit") {
    if (def.type === "year" && typeof arg.value === "number")
      return { kind: "literal_year", value: arg.value };
    if (def.type === "month" && typeof arg.value === "string")
      return { kind: "literal_month", value: arg.value };
    if (def.type === "date" && typeof arg.value === "string")
      return { kind: "literal_date", value: arg.value };
    return undefined;
  }
  return ExprSchema.safeParse(arg).success ? undefined : (arg as TimeExpr);
}

function argAsExpr(arg: Expr | TimeExpr): Expr {
  const asExpr = ExprSchema.safeParse(arg);
  return asExpr.success ? asExpr.data : { kind: "time_eval", time: arg as TimeExpr };
}

function defaultAsArg(def: ParamDef): Expr | TimeExpr | undefined {
  if (def.default === undefined) return undefined;
  if (Array.isArray(def.default)) return undefined;
  if (TIME_PARAM_TYPES.has(def.type))
    return argAsTime({ kind: "lit", value: def.default as Scalar }, def);
  return { kind: "lit", value: def.default as Scalar };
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
  const bound = new Map<string, Expr | TimeExpr>();
  const listForwards = new Map<string, string>();
  for (const def of callee.params) {
    const arg = call.args[def.name];
    if (arg && (def.type === "string_list" || def.type === "number_list")) {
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
      continue;
    }
    const value = arg ?? defaultAsArg(def);
    if (value) bound.set(def.name, value);
  }
  const rename = (id: string) => (id === callee.output ? outputId : `${prefix}${id}`);
  const nodes = callee.nodes.map((node) =>
    renameNodeRefs(
      mapParamRefs(
        node,
        (name) => {
          const forward = listForwards.get(name);
          if (forward) return { kind: "param", name: forward };
          const arg = bound.get(name);
          if (!arg) {
            const def = defs.get(name);
            if (!def || !(def.type === "string_list" || def.type === "number_list"))
              diagnostics.push(missingArg(call, callee, name));
            return { kind: "param", name: `${prefix}${name}` };
          }
          return argAsExpr(arg);
        },
        (name) => {
          const arg = bound.get(name);
          const def = defs.get(name);
          const time = arg && def ? argAsTime(arg, def) : undefined;
          if (!time) {
            diagnostics.push(missingArg(call, callee, name));
            return { kind: "param_ref", param: `${prefix}${name}` };
          }
          return time;
        },
      ),
      rename,
    ),
  );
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
