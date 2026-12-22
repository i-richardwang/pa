import { type JOIN_STEP_OPS, STEP_OPS } from "../protocol/hybrid_shape.ts";
import { syntax, unwrapJsonInput } from "./json_input.ts";
import { canonical, isRecord } from "../protocol/schema_primitives.ts";
import {
  formatExpr,
  formatTimeBinding,
  formatTimeExpr,
  parseExpr,
  parseTimeBinding,
  parseTimeExpr,
} from "./expr_parser.ts";
import { IDENT_RE, type OrderSpec, type ParamDef } from "../protocol/schema_primitives.ts";
import {
  SAFE_RATIO_WHERE,
  validateUnit,
  type AnalysisUnit,
  type CallArg,
  type DerivedColumn,
  type Expr,
  type GraphNode,
  type JoinKeyPair,
  type MeasureSpec,
  type OrgAttribution,
  type RegressionAssertion,
  type RowInvariant,
  type SelectItem,
  type TableInvariant,
  type UnitInvariant,
  type WindowExpr,
} from "./ir.ts";
import {
  PERIOD_EDGE_KINDS,
  type HorizonGuard,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import { KernelError, own, type KernelDiagnostic, type QuantityKind } from "../protocol/types.ts";

type HybridExpr = string | Expr;
type HybridArg = string | number | boolean | null | string[] | CallArg;
type HybridOrder = string | OrderSpec;
type HybridJoinKey = string | JoinKeyPair;
type HybridInvariant = (Omit<RowInvariant, "expr"> & { expr: HybridExpr }) | TableInvariant;

interface HybridMeasure {
  op: MeasureSpec["op"];
  column?: string;
  column_b?: string;
  quantile?: number;
  where?: HybridExpr;
  numerator?: HybridMeasure;
  denominator?: HybridMeasure;
  title?: string;
  quantity?: QuantityKind;
}

interface HybridDerivedColumn {
  expr: HybridExpr;
  title?: string;
  quantity?: QuantityKind;
}

interface HybridHorizonGuard {
  anchor_col: string;
  /** `"18 month"`; singular or plural `day` / `month` / `year`. */
  window: string;
  policy?: HorizonGuard["policy"];
  flag_column?: string;
}

type HybridStepBase = {
  id: string;
  label?: string;
};
type HybridScanStep = HybridStepBase & {
  op: "scan";
  source: string;
  time: string | TimeBinding;
  alias_org_context?: string;
};
type HybridSurveySummarizeStep = HybridStepBase & {
  op: "survey_summarize";
  source: string;
  time: string | TimeBinding;
  where?: HybridExpr;
  answer_derive?: Record<string, HybridExpr | HybridDerivedColumn>;
  by: string[];
  measures: Record<string, HybridMeasure>;
  alias_org_context?: string;
};
type HybridAttachSurvivalStep = HybridStepBase & {
  op: "attach_survival";
  from: string;
  source: string;
  time: string | TimeBinding;
  entity_col: string;
  extra_on?: HybridJoinKey[];
  right_prefix?: string;
  horizon_guard?: HybridHorizonGuard;
};
type HybridCallStep = HybridStepBase & {
  op: "call";
  unit_id: string;
  version?: string;
  args: Record<string, HybridArg>;
};
type HybridFilterStep = HybridStepBase & {
  op: "filter";
  from: string;
  where: HybridExpr;
};
type HybridSelectStep = HybridStepBase & {
  op: "select";
  from: string;
  cols: (string | SelectItem)[];
};
type HybridDeriveStep = HybridStepBase & {
  op: "derive";
  from: string;
  cols: Record<string, HybridExpr | HybridDerivedColumn>;
};
type HybridDedupeStep = HybridStepBase & {
  op: "dedupe";
  from: string;
  by: string[];
  order: HybridOrder[];
  keep: "first" | "last";
};
type HybridJoinStep = HybridStepBase & {
  op: "left_join" | "full_join" | "inner_join" | "semi_join" | "anti_join";
  left: string;
  right: string;
  on: HybridJoinKey[];
  right_prefix?: string;
  org_attribution?: "left" | "right" | OrgAttribution;
  horizon_guard?: HybridHorizonGuard;
};
type HybridWindowStep = HybridStepBase & {
  op: "window";
  from: string;
  by: string[];
  order: HybridOrder[];
  functions: Record<string, WindowExpr>;
};
type HybridAggregateStep = HybridStepBase & {
  op: "aggregate";
  from: string;
  by: string[];
  measures: Record<string, HybridMeasure>;
};
type HybridUnionStep = HybridStepBase & {
  op: "union";
  inputs: string[];
  mode: "all" | "distinct";
};
type HybridSortLimitStep = HybridStepBase & {
  op: "sort_limit";
  from: string;
  order: HybridOrder[];
  limit?: number;
};
const TIME_KEYS = ["time", "at", "during", "latest_on_or_before"];
type JoinStepOp = (typeof JOIN_STEP_OPS)[number];
const STEP_KEYS: Record<Exclude<(typeof STEP_OPS)[number], JoinStepOp> | "join", string[]> = {
  scan: ["source", ...TIME_KEYS, "alias_org_context"],
  survey_summarize: [
    "source",
    ...TIME_KEYS,
    "where",
    "answer_derive",
    "by",
    "group_by",
    "measures",
    "alias_org_context",
  ],
  attach_survival: [
    "from",
    "input",
    "source",
    ...TIME_KEYS,
    "entity_col",
    "extra_on",
    "right_prefix",
    "prefix",
    "horizon_guard",
  ],
  call: ["unit_id", "version", "args"],
  filter: ["from", "input", "where", "predicate"],
  select: ["from", "input", "cols", "columns"],
  derive: ["from", "input", "cols", "columns"],
  dedupe: ["from", "input", "by", "partition_by", "order", "order_by", "keep"],
  join: [
    "left",
    "right",
    "on",
    "right_prefix",
    "prefix",
    "org_attribution",
    "horizon_guard",
    "join_type",
    "type",
  ],
  window: ["from", "input", "by", "partition_by", "order", "order_by", "functions"],
  aggregate: ["from", "input", "by", "group_by", "measures"],
  union: ["inputs", "mode"],
  sort_limit: ["from", "input", "order", "order_by", "limit"],
};
const JOIN_OPS: Record<JoinStepOp, JoinKind> = {
  left_join: "left",
  full_join: "full",
  inner_join: "inner",
  semi_join: "semi",
  anti_join: "anti",
};
type JoinKind = Extract<GraphNode, { op: "join" }>["join_type"];

type HybridStep =
  | HybridScanStep
  | HybridSurveySummarizeStep
  | HybridAttachSurvivalStep
  | HybridCallStep
  | HybridFilterStep
  | HybridSelectStep
  | HybridDeriveStep
  | HybridDedupeStep
  | HybridJoinStep
  | HybridWindowStep
  | HybridAggregateStep
  | HybridUnionStep
  | HybridSortLimitStep;

interface HybridUnit {
  id: string;
  title: string;
  description?: string;
  domain?: string;
  primary_measure?: string;
  version: string;
  status: AnalysisUnit["status"];
  space: AnalysisUnit["space"];
  params: ParamDef[];
  steps: HybridStep[];
  output: string;
  lineage?: AnalysisUnit["lineage"];
  assertions?: RegressionAssertion[];
  invariants?: HybridInvariant[];
}

type Rec = Record<string, unknown>;

const COMMON_KEYS = ["id", "op", "label"];
function rejectUnknown(raw: Rec, allowed: string[], nodeId: string, where: string): void {
  const unknown = Object.keys(raw).filter((k) => !allowed.includes(k));
  if (unknown.length)
    throw syntax(
      nodeId,
      `${where}不支持字段 ${unknown.join("、")}`,
      `可用字段：${allowed.join("、")}`,
    );
}

/** Reads the first present alias; supplying two aliases of one field is ambiguous. */
function alias(raw: Rec, nodeId: string, names: string[]): unknown {
  const present = names.filter((n) => raw[n] !== undefined);
  if (present.length > 1)
    throw syntax(
      nodeId,
      `步骤「${nodeId}」同时给出了 ${present.join(" 与 ")}`,
      `只保留其中一个（推荐 ${names[0]}）`,
    );
  return present.length ? raw[present[0]!] : undefined;
}

function need<T>(value: T | undefined, nodeId: string, field: string, hint: string): T {
  if (value === undefined) throw syntax(nodeId, `步骤「${nodeId}」缺少字段「${field}」`, hint);
  return value;
}

function leafExpr(value: unknown, nodeId: string): Expr {
  return (typeof value === "string" ? parseExpr(value, nodeId) : value) as Expr;
}

function compileOrder(value: unknown, nodeId: string): OrderSpec[] {
  if (value === undefined) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.map((item) => {
    if (typeof item !== "string") return item as OrderSpec;
    const m = /^\s*(\S+)(?:\s+(asc|desc))?\s*$/i.exec(item);
    if (!m)
      throw syntax(
        nodeId,
        `排序项「${item}」格式不合法`,
        '写作 "column desc" 或 "column asc"（默认 asc）',
      );
    return { column: m[1]!, direction: (m[2]?.toLowerCase() ?? "asc") as OrderSpec["direction"] };
  });
}

function compileJoinKeys(value: unknown, nodeId: string, field = "on"): JoinKeyPair[] {
  const items = typeof value === "string" ? [value] : value;
  if (!Array.isArray(items))
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 ${field} 必须是数组`,
      '写作 ["employee_key"] 或 ["left_col = right_col"]；标量对齐写 []',
    );
  return items.map((item) => {
    if (typeof item !== "string") return item as JoinKeyPair;
    const m = /^\s*([^=\s]+)\s*(?:==?\s*([^=\s]+)\s*)?$/.exec(item);
    if (!m)
      throw syntax(nodeId, `关联键「${item}」格式不合法`, '写作 "col" 或 "left_col = right_col"');
    return { left: m[1]!, right: m[2] ?? m[1]! };
  });
}

function compileOrgAttribution(value: unknown): OrgAttribution {
  return typeof value === "string"
    ? ({ mode: value } as OrgAttribution)
    : (value as OrgAttribution);
}

const HORIZON_KEYS = ["anchor_col", "window", "amount", "unit", "policy", "flag_column"];

function compileHorizonGuard(value: unknown, nodeId: string): HorizonGuard {
  if (!isRecord(value))
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 horizon_guard 必须是对象`,
      '写作 { "anchor_col": "event_date", "window": "18 month", "policy": "exclude_immature" }',
    );
  rejectUnknown(value, HORIZON_KEYS, nodeId, `步骤「${nodeId}」的 horizon_guard `);
  let amount = value.amount;
  let unit = value.unit;
  if (value.window !== undefined) {
    const m = /^\s*(\d+)\s+(day|month|year)s?\s*$/i.exec(String(value.window));
    if (!m || amount !== undefined || unit !== undefined)
      throw syntax(
        nodeId,
        `步骤「${nodeId}」的 horizon_guard.window「${String(value.window)}」不合法`,
        '写作 "18 month"（单位 day / month / year），且不要与 amount / unit 同时给出',
      );
    amount = Number(m[1]);
    unit = m[2]!.toLowerCase();
  }
  return {
    anchor_col: value.anchor_col,
    amount,
    unit,
    policy: value.policy ?? "exclude_immature",
    ...(value.flag_column !== undefined ? { flag_column: value.flag_column } : {}),
  } as HorizonGuard;
}

function compileDeriveColumns(
  value: unknown,
  nodeId: string,
  field = "cols",
): Record<string, DerivedColumn> {
  if (!isRecord(value))
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 ${field} 必须是对象`,
      '写作 { "new_col": "a / b" } 或 { "new_col": { "expr": "a / b", "title": "..." } }',
    );
  return Object.fromEntries(
    Object.entries(value).map(([name, spec]) => {
      if (typeof spec === "string") return [name, { expr: parseExpr(spec, nodeId) }];
      if (!isRecord(spec) || spec.expr === undefined)
        throw syntax(
          nodeId,
          `计算字段「${name}」必须是 SQL 字符串或 { expr, title?, quantity? }`,
          `例如 "${name}": "a / b"；聚合请用 aggregate，开窗请用 window`,
        );
      return [name, { ...spec, expr: leafExpr(spec.expr, nodeId) }];
    }),
  ) as Record<string, DerivedColumn>;
}

function compileMeasure(value: unknown, nodeId: string, name: string): MeasureSpec {
  if (!isRecord(value))
    throw syntax(
      nodeId,
      `指标「${name}」必须是结构化对象，不能写成算式字符串${typeof value === "string" ? `「${value}」` : ""}`,
      `写作 { "op": "count_distinct", "column": "...", "where": "..." }；比率用 { "op": "safe_ratio", "numerator": {...}, "denominator": {...} }，聚合后的算术请在后续 derive 步骤完成`,
    );
  if (value.op === "safe_ratio" && value.where !== undefined)
    throw syntax(
      nodeId,
      `指标「${name}」：${SAFE_RATIO_WHERE}`,
      '写作 { "op": "safe_ratio", "numerator": { "op": "count", "where": "..." }, "denominator": { "op": "count" } }',
    );
  const out: Rec = { ...value };
  if (value.where !== undefined) out.where = leafExpr(value.where, nodeId);
  if (value.numerator !== undefined)
    out.numerator = compileMeasure(value.numerator, nodeId, `${name}.numerator`);
  if (value.denominator !== undefined)
    out.denominator = compileMeasure(value.denominator, nodeId, `${name}.denominator`);
  return out as unknown as MeasureSpec;
}

function compileMeasures(value: unknown, nodeId: string): Record<string, MeasureSpec> {
  if (!isRecord(value))
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 measures 必须是对象`,
      '写作 { "headcount": { "op": "count_distinct", "column": "..." } }',
    );
  return Object.fromEntries(
    Object.entries(value).map(([name, m]) => [name, compileMeasure(m, nodeId, name)]),
  );
}

function compileWindowFunctions(value: unknown, nodeId: string): Record<string, WindowExpr> {
  if (!isRecord(value))
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 functions 必须是对象`,
      '写作 { "prev_date": { "fn": "lag", "column": "event_date" } }',
    );
  for (const [name, fn] of Object.entries(value))
    if (!isRecord(fn))
      throw syntax(
        nodeId,
        `窗口函数「${name}」必须是结构化对象，不能写成字符串${typeof fn === "string" ? `「${fn}」` : ""}`,
        '写作 { "fn": "lag", "column": "...", "offset": 1 } 或 { "fn": "sum", "column": "...", "frame": "running" }；行级算术请在后续 derive 步骤完成',
      );
  return value as Record<string, WindowExpr>;
}

const PARAM_TOKEN_RE =
  /^\s*param\s*\(\s*(?:'([a-z][a-z0-9_]*)'|"([a-z][a-z0-9_]*)"|([a-z][a-z0-9_]*))\s*\)\s*$/i;

function paramToken(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const m = PARAM_TOKEN_RE.exec(value);
  return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

function compileGroupBy(
  value: unknown,
  nodeId: string,
): { group_by: string[]; group_by_param?: string } {
  const items = value === undefined ? [] : typeof value === "string" ? [value] : value;
  if (!Array.isArray(items) || !items.every((x) => typeof x === "string"))
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 by 必须是列名数组或 param(name)`,
      '写作 ["dimension_key"]、[] 或 ["param(group_by)"]',
    );
  let groupByParam: string | undefined;
  const cols: string[] = [];
  for (const item of items) {
    const p = paramToken(item);
    if (p) {
      if (groupByParam)
        throw syntax(
          nodeId,
          `步骤「${nodeId}」的 by 最多引用一个 dimensions 参数`,
          "合并为一个 dimensions 参数传入",
        );
      groupByParam = p;
    } else cols.push(item);
  }
  return groupByParam ? { group_by: cols, group_by_param: groupByParam } : { group_by: cols };
}

function compileJoinOn(value: unknown, nodeId: string): { on: JoinKeyPair[]; on_param?: string } {
  const items = typeof value === "string" ? [value] : value;
  if (!Array.isArray(items))
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 on 必须是数组`,
      '写作 ["employee_key"]、["left_col = right_col"] 或 ["param(group_by)"]；标量对齐写 []',
    );
  let onParam: string | undefined;
  const staticItems: unknown[] = [];
  for (const item of items) {
    const p = paramToken(item);
    if (p) {
      if (onParam)
        throw syntax(
          nodeId,
          `步骤「${nodeId}」的 on 最多引用一个 dimensions 参数`,
          "合并为一个 dimensions 参数传入",
        );
      onParam = p;
    } else staticItems.push(item);
  }
  const on = compileJoinKeys(staticItems, nodeId, "on");
  return onParam ? { on, on_param: onParam } : { on };
}

/** Call arguments: JSON scalars are literals, string arrays are `dimensions`, `param(x)` forwards, other strings try time syntax. */
function compileCallArg(value: unknown, nodeId: string): CallArg {
  if (value === null || typeof value === "number" || typeof value === "boolean")
    return { kind: "lit", value };
  if (Array.isArray(value)) {
    if (!value.every((v) => typeof v === "string" && IDENT_RE.test(v)))
      throw syntax(
        nodeId,
        `步骤「${nodeId}」的维度参数数组包含非法列名`,
        '维度列表参数必须为小写 snake_case 列名数组，例如 ["dimension_key"] 或 []',
      );
    return { kind: "dimensions", columns: value };
  }
  if (typeof value !== "string") return value as CallArg;
  if (/^\s*param\s*\(/i.test(value)) return parseExpr(value, nodeId);
  try {
    const time = parseTimeExpr(value, nodeId);
    if (time.kind !== "event_col") return time;
  } catch (error) {
    if (!(error instanceof KernelError)) throw error;
  }
  return { kind: "lit", value };
}

function compileScanTime(raw: Rec, nodeId: string): TimeBinding {
  const fields = TIME_KEYS.filter((k) => raw[k] !== undefined);
  if (fields.length !== 1)
    throw syntax(
      nodeId,
      fields.length
        ? `步骤「${nodeId}」同时给出了 ${fields.join(" 与 ")}`
        : `步骤「${nodeId}」缺少数据源时间绑定 time`,
      '写作 "time": "at(clock)"、"during(start_of_year(clock), clock)"、"latest_on_or_before(clock)" 或 "all_history"',
    );
  const field = fields[0]!;
  const value = raw[field];
  if (field === "time") return parseTimeBinding(value, nodeId);
  if (field === "during") {
    if (typeof value === "string") return parseTimeBinding(`during(${value})`, nodeId);
    if (!Array.isArray(value) || value.length !== 2)
      throw syntax(
        nodeId,
        `步骤「${nodeId}」的 during 必须是 [起点, 终点]`,
        '写作 "time": "during(起点, 终点)"',
      );
    return parseTimeBinding({ mode: "during", from: value[0], to: value[1] }, nodeId);
  }
  return parseTimeBinding({ mode: field, point: value }, nodeId);
}

function compileStep(raw: unknown, index: number): GraphNode {
  if (!isRecord(raw))
    throw syntax(
      "",
      `第 ${index + 1} 个步骤必须是 JSON 对象`,
      '每个步骤写作 { "id": "...", "op": "...", ... }',
    );
  const id = raw.id;
  if (typeof id !== "string" || !id)
    throw syntax(
      "",
      `第 ${index + 1} 个步骤缺少 id`,
      "每个步骤都需要唯一的 snake_case id，供 from / left / right / inputs 引用",
    );
  const op = raw.op;
  const family = typeof op === "string" ? (own(JOIN_OPS, op) ? "join" : op) : "";
  const keys = own(STEP_KEYS, family);
  if (!keys)
    throw syntax(
      id,
      `步骤「${id}」的 op「${String(op)}」不受支持`,
      `可用 op：${STEP_OPS.join("、")}`,
    );
  rejectUnknown(raw, [...COMMON_KEYS, ...keys], id, `步骤「${id}」（${String(op)}）`);
  const base = { id, ...(raw.label !== undefined ? { label: raw.label as string } : {}) };
  const from = () => need(alias(raw, id, ["from", "input"]), id, "from", "填写上游步骤 id");
  switch (family) {
    case "scan":
      return {
        ...base,
        op: "scan",
        source: need(raw.source, id, "source", "填写目录中的数据源 id") as string,
        time: compileScanTime(raw, id),
        ...(raw.alias_org_context !== undefined
          ? { alias_org_context: raw.alias_org_context as string }
          : {}),
      };
    case "survey_summarize":
      return {
        ...base,
        op: "survey_summarize",
        source: need(raw.source, id, "source", "填写目录中的强匿名问卷 id") as string,
        time: compileScanTime(raw, id),
        ...(raw.where !== undefined ? { where: leafExpr(raw.where, id) } : {}),
        ...(raw.answer_derive !== undefined
          ? { answer_derive: compileDeriveColumns(raw.answer_derive, id, "answer_derive") }
          : {}),
        ...compileGroupBy(alias(raw, id, ["by", "group_by"]), id),
        measures: compileMeasures(
          need(raw.measures, id, "measures", '写作 { "n": { "op": "count" } }'),
          id,
        ),
        ...(raw.alias_org_context !== undefined
          ? { alias_org_context: raw.alias_org_context as string }
          : {}),
      };
    case "attach_survival": {
      const prefix = alias(raw, id, ["right_prefix", "prefix"]);
      return {
        ...base,
        op: "attach_survival",
        input: from() as string,
        source: need(raw.source, id, "source", "填写目录中的全局存续流 id") as string,
        time: compileScanTime(raw, id),
        entity_col: need(raw.entity_col, id, "entity_col", "填写上游的实体键列") as string,
        ...(raw.extra_on !== undefined
          ? { extra_on: compileJoinKeys(raw.extra_on, id, "extra_on") }
          : {}),
        ...(prefix !== undefined ? { right_prefix: prefix as string } : {}),
        ...(raw.horizon_guard !== undefined
          ? { horizon_guard: compileHorizonGuard(raw.horizon_guard, id) }
          : {}),
      };
    }
    case "call": {
      const args = raw.args ?? {};
      if (!isRecord(args))
        throw syntax(id, `步骤「${id}」的 args 必须是对象`, '写作 { "param_name": 2025 }');
      return {
        ...base,
        op: "call",
        unit_id: need(raw.unit_id, id, "unit_id", "填写认证单元 id") as string,
        ...(raw.version !== undefined ? { version: raw.version as string } : {}),
        args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, compileCallArg(v, id)])),
      };
    }
    case "filter":
      return {
        ...base,
        op: "filter",
        input: from() as string,
        predicate: leafExpr(
          need(alias(raw, id, ["where", "predicate"]), id, "where", "填写布尔条件，例如 a = 'x'"),
          id,
        ),
      };
    case "select": {
      const cols = need(
        alias(raw, id, ["cols", "columns"]),
        id,
        "cols",
        '写作 ["col", "col as alias"] 或 ["param(group_by)", "metric"]',
      );
      if (!Array.isArray(cols))
        throw syntax(
          id,
          `步骤「${id}」的 cols 必须是数组`,
          '写作 ["col", "col as alias"] 或 ["param(group_by)", "metric"]',
        );
      let columnsParam: string | undefined;
      const items: SelectItem[] = [];
      for (const c of cols) {
        if (typeof c === "string") {
          const p = paramToken(c);
          if (p) {
            if (columnsParam)
              throw syntax(
                id,
                `步骤「${id}」的 cols 最多引用一个 dimensions 参数`,
                "合并为一个 dimensions 参数传入",
              );
            columnsParam = p;
            continue;
          }
          const m = /^\s*(\S+)(?:\s+as\s+(\S+))?\s*$/i.exec(c);
          if (!m) throw syntax(id, `选择列「${c}」格式不合法`, '写作 "col" 或 "col as alias"');
          items.push(m[2] ? { column: m[1]!, as: m[2] } : { column: m[1]! });
        } else {
          items.push(c as SelectItem);
        }
      }
      if (!columnsParam && items.length === 0)
        throw syntax(
          id,
          `步骤「${id}」的 cols 不能为空`,
          '至少保留一列，例如 ["param(group_by)", "metric"]',
        );
      return {
        ...base,
        op: "select",
        input: from() as string,
        columns: items,
        ...(columnsParam ? { columns_param: columnsParam } : {}),
      };
    }
    case "derive":
      return {
        ...base,
        op: "derive",
        input: from() as string,
        columns: compileDeriveColumns(
          need(alias(raw, id, ["cols", "columns"]), id, "cols", '写作 { "new_col": "a / b" }'),
          id,
        ),
      };
    case "dedupe":
      return {
        ...base,
        op: "dedupe",
        input: from() as string,
        partition_by: need(
          alias(raw, id, ["by", "partition_by"]),
          id,
          "by",
          "填写去重键",
        ) as string[],
        order_by: compileOrder(alias(raw, id, ["order", "order_by"]), id),
        keep: (raw.keep ?? "first") as "first" | "last",
      };
    case "join": {
      const declared = alias(raw, id, ["join_type", "type"]);
      if (op !== "join" && declared !== undefined)
        throw syntax(
          id,
          `步骤「${id}」的 ${String(op)} 已隐含关联类型`,
          "删除 join_type / type 字段",
        );
      const prefix = alias(raw, id, ["right_prefix", "prefix"]);
      return {
        ...base,
        op: "join",
        left: need(raw.left, id, "left", "填写左侧步骤 id") as string,
        right: need(raw.right, id, "right", "填写右侧步骤 id") as string,
        join_type: (op === "join"
          ? need(
              declared,
              id,
              "join_type",
              "填写 inner / left / full / semi / anti，或改用 left_join 等简写",
            )
          : own(JOIN_OPS, op as string)) as JoinKind,
        ...compileJoinOn(need(raw.on, id, "on", "填写关联键；标量对齐写 []"), id),
        ...(prefix !== undefined ? { right_prefix: prefix as string } : {}),
        ...(raw.org_attribution !== undefined
          ? { org_attribution: compileOrgAttribution(raw.org_attribution) }
          : {}),
        ...(raw.horizon_guard !== undefined
          ? { horizon_guard: compileHorizonGuard(raw.horizon_guard, id) }
          : {}),
      };
    }
    case "window":
      return {
        ...base,
        op: "window",
        input: from() as string,
        partition_by: (alias(raw, id, ["by", "partition_by"]) ?? []) as string[],
        order_by: compileOrder(alias(raw, id, ["order", "order_by"]), id),
        functions: compileWindowFunctions(
          need(raw.functions, id, "functions", '写作 { "prev": { "fn": "lag", "column": "..." } }'),
          id,
        ),
      };
    case "aggregate":
      return {
        ...base,
        op: "aggregate",
        input: from() as string,
        ...compileGroupBy(alias(raw, id, ["by", "group_by"]), id),
        measures: compileMeasures(
          need(raw.measures, id, "measures", '写作 { "n": { "op": "count" } }'),
          id,
        ),
      };
    case "union":
      return {
        ...base,
        op: "union",
        inputs: need(raw.inputs, id, "inputs", "填写至少两个上游步骤 id") as string[],
        mode: (raw.mode ?? "all") as "all" | "distinct",
      };
    case "sort_limit":
      return {
        ...base,
        op: "sort_limit",
        input: from() as string,
        order_by: compileOrder(
          need(alias(raw, id, ["order", "order_by"]), id, "order", '写作 ["col desc"]'),
          id,
        ),
        ...(raw.limit !== undefined ? { limit: raw.limit as number } : {}),
      };
    default:
      throw syntax(id, "不支持的步骤", STEP_OPS.join("、"));
  }
}

/** Compiles every step and reports all step-level syntax errors at once. */
export function compileHybridSteps(raw: unknown): GraphNode[] {
  const steps = unwrapJsonInput(raw, "steps");
  if (!Array.isArray(steps) || !steps.length)
    throw syntax(
      "",
      "steps 必须是非空数组",
      '写作 "steps": [{ "id": "base", "op": "scan", ... }, ...]',
    );
  const nodes: GraphNode[] = [];
  const diagnostics: KernelDiagnostic[] = [];
  steps.forEach((step, i) => {
    try {
      nodes.push(compileStep(step, i));
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      diagnostics.push(...error.diagnostics);
    }
  });
  if (diagnostics.length) throw new KernelError(diagnostics);
  return nodes;
}

const UNIT_KEYS = [
  "id",
  "title",
  "description",
  "domain",
  "primary_measure",
  "version",
  "status",
  "space",
  "params",
  "steps",
  "nodes",
  "output",
  "lineage",
  "assertions",
  "invariants",
];

export function compileInvariants(raw: unknown): UnitInvariant[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw))
    throw syntax(
      "",
      "invariants 必须是数组",
      '写作 invariants: [{ id: "...", scope: "row", ... }]',
    );
  return raw.map((item) => {
    if (!isRecord(item) || item.scope !== "row") return item as UnitInvariant;
    return { ...item, expr: leafExpr(item.expr, "") } as UnitInvariant;
  });
}

/** Compiles Strict-Op Hybrid (`steps`) or a raw `AnalysisUnit` (`nodes`) into a validated unit. */
export function compileHybridUnit(input: unknown): AnalysisUnit {
  const raw = unwrapJsonInput(input, "query");
  if (!isRecord(raw))
    throw syntax("", "分析单元必须是 JSON 对象", '写作 { "title": "...", "steps": [...] }');
  rejectUnknown(raw, UNIT_KEYS, "", "分析单元");
  if (raw.steps !== undefined && raw.nodes !== undefined)
    throw syntax(
      "",
      "分析单元同时给出了 steps 与 nodes",
      "Strict-Op Hybrid 用 steps；原始 IR 用 nodes；二选一",
    );
  const nodes = raw.steps !== undefined ? compileHybridSteps(raw.steps) : raw.nodes;
  if (nodes === undefined)
    throw syntax("", "分析单元缺少 steps", '写作 "steps": [{ "id": "base", "op": "scan", ... }]');
  const last = Array.isArray(nodes) ? nodes.at(-1) : undefined;
  const optional = (key: string) => (raw[key] !== undefined ? { [key]: raw[key] } : {});
  const result = validateUnit({
    id: raw.id ?? "draft_query",
    title: raw.title ?? "探索分析",
    ...optional("description"),
    ...optional("domain"),
    ...optional("primary_measure"),
    version: typeof raw.version === "number" ? String(raw.version) : (raw.version ?? "1"),
    status: raw.status ?? "draft",
    space: raw.space ?? "personal",
    params: raw.params ?? [],
    nodes,
    output: raw.output ?? (isRecord(last) ? last.id : undefined),
    ...optional("lineage"),
    ...optional("assertions"),
    ...(raw.invariants !== undefined ? { invariants: compileInvariants(raw.invariants) } : {}),
  });
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result.unit;
}

function textOr<T>(
  original: T,
  render: () => string,
  reparse: (text: string) => unknown,
): string | T {
  try {
    const text = render();
    if (canonical(reparse(text)) === canonical(original)) return text;
  } catch (error) {
    if (!(error instanceof KernelError) && !(error instanceof TypeError)) throw error;
  }
  return original;
}

const formatLeaf = (e: Expr): HybridExpr =>
  textOr(
    e,
    () => formatExpr(e),
    (s) => parseExpr(s),
  );

const TIME_KINDS = new Set<string>([
  "clock",
  ...PERIOD_EDGE_KINDS,
  "shift",
  "event_col",
  "shift_event",
  "literal_date",
  "literal_month",
  "literal_year",
  "param_ref",
]);

function formatCallArg(arg: CallArg): HybridArg {
  if (arg.kind === "dimensions") return arg.columns;
  if (arg.kind === "lit" && arg.scalar === undefined && typeof arg.value !== "string")
    return arg.value;
  const render = (): string => {
    if (arg.kind === "lit" && typeof arg.value === "string") return arg.value;
    if (arg.kind === "param") return `param(${arg.name})`;
    if (TIME_KINDS.has(arg.kind)) return formatTimeExpr(arg as TimeExpr);
    throw new TypeError("No text form");
  };
  return textOr(arg, render, (s) => compileCallArg(s, ""));
}

function formatMeasure(m: MeasureSpec): HybridMeasure {
  if (m.op === "safe_ratio")
    return {
      ...m,
      numerator: formatMeasure(m.numerator),
      denominator: formatMeasure(m.denominator),
    };
  return { ...m, ...(m.where ? { where: formatLeaf(m.where) } : {}) };
}

const formatOrder = (order: OrderSpec[]) => order.map((o) => `${o.column} ${o.direction}`);

const formatKeys = (keys: JoinKeyPair[]): HybridJoinKey[] =>
  keys.map((p) => (p.left === p.right ? p.left : `${p.left} = ${p.right}`));

const formatBinding = (time: TimeBinding) =>
  textOr(
    time,
    () => formatTimeBinding(time),
    (s) => parseTimeBinding(s),
  );

function formatDerived(columns: Record<string, DerivedColumn>) {
  return mapValues(columns, (d) => {
    const expr = formatLeaf(d.expr);
    if (d.title === undefined && d.quantity === undefined && typeof expr === "string") return expr;
    return { ...d, expr };
  });
}

function formatHorizon(hg: HorizonGuard): HybridHorizonGuard {
  return {
    anchor_col: hg.anchor_col,
    window: `${hg.amount} ${hg.unit}`,
    policy: hg.policy,
    ...(hg.flag_column !== undefined ? { flag_column: hg.flag_column } : {}),
  };
}

const mapValues = <A, B>(record: Record<string, A>, fn: (a: A) => B): Record<string, B> =>
  Object.fromEntries(Object.entries(record).map(([k, v]) => [k, fn(v)]));

function formatStep(node: GraphNode): HybridStep {
  const base = { id: node.id, ...(node.label !== undefined ? { label: node.label } : {}) };
  switch (node.op) {
    case "scan":
      return {
        ...base,
        op: "scan",
        source: node.source,
        time: formatBinding(node.time),
        ...(node.alias_org_context !== undefined
          ? { alias_org_context: node.alias_org_context }
          : {}),
      };
    case "survey_summarize":
      return {
        ...base,
        op: "survey_summarize",
        source: node.source,
        time: formatBinding(node.time),
        ...(node.where ? { where: formatLeaf(node.where) } : {}),
        ...(node.answer_derive ? { answer_derive: formatDerived(node.answer_derive) } : {}),
        by: [...(node.group_by_param ? [`param(${node.group_by_param})`] : []), ...node.group_by],
        measures: mapValues(node.measures, formatMeasure),
        ...(node.alias_org_context !== undefined
          ? { alias_org_context: node.alias_org_context }
          : {}),
      };
    case "attach_survival":
      return {
        ...base,
        op: "attach_survival",
        from: node.input,
        source: node.source,
        time: formatBinding(node.time),
        entity_col: node.entity_col,
        ...(node.extra_on ? { extra_on: formatKeys(node.extra_on) } : {}),
        ...(node.right_prefix !== undefined ? { right_prefix: node.right_prefix } : {}),
        ...(node.horizon_guard ? { horizon_guard: formatHorizon(node.horizon_guard) } : {}),
      };
    case "call":
      return {
        ...base,
        op: "call",
        unit_id: node.unit_id,
        ...(node.version !== undefined ? { version: node.version } : {}),
        args: mapValues(node.args, formatCallArg),
      };
    case "filter":
      return { ...base, op: "filter", from: node.input, where: formatLeaf(node.predicate) };
    case "select":
      return {
        ...base,
        op: "select",
        from: node.input,
        cols: [
          ...(node.columns_param ? [`param(${node.columns_param})`] : []),
          ...node.columns.map((c) =>
            c.title !== undefined ? c : c.as !== undefined ? `${c.column} as ${c.as}` : c.column,
          ),
        ],
      };
    case "derive":
      return {
        ...base,
        op: "derive",
        from: node.input,
        cols: formatDerived(node.columns),
      };
    case "dedupe":
      return {
        ...base,
        op: "dedupe",
        from: node.input,
        by: node.partition_by,
        order: formatOrder(node.order_by),
        keep: node.keep,
      };
    case "join": {
      const oa = node.org_attribution;
      const hg = node.horizon_guard;
      return {
        ...base,
        op: `${node.join_type}_join`,
        left: node.left,
        right: node.right,
        on: [...(node.on_param ? [`param(${node.on_param})`] : []), ...formatKeys(node.on)],
        ...(node.right_prefix !== undefined ? { right_prefix: node.right_prefix } : {}),
        ...(oa
          ? {
              org_attribution:
                oa.mode !== "explicit" && Object.keys(oa).length === 1 ? oa.mode : oa,
            }
          : {}),
        ...(hg ? { horizon_guard: formatHorizon(hg) } : {}),
      };
    }
    case "window":
      return {
        ...base,
        op: "window",
        from: node.input,
        by: node.partition_by,
        order: formatOrder(node.order_by),
        functions: node.functions,
      };
    case "aggregate":
      return {
        ...base,
        op: "aggregate",
        from: node.input,
        by: [...(node.group_by_param ? [`param(${node.group_by_param})`] : []), ...node.group_by],
        measures: mapValues(node.measures, formatMeasure),
      };
    case "union":
      return { ...base, op: "union", inputs: node.inputs, mode: node.mode };
    case "sort_limit":
      return {
        ...base,
        op: "sort_limit",
        from: node.input,
        order: formatOrder(node.order_by),
        ...(node.limit !== undefined ? { limit: node.limit } : {}),
      };
  }
}

/**
 * Canonical Strict-Op Hybrid view of a unit; `compileHybridUnit` inverts it exactly. Published
 * cards omit `assertions`: their expected values were recorded under the author's scope.
 */
export function formatHybridUnit(
  unit: AnalysisUnit,
  { include_assertions = true }: { include_assertions?: boolean } = {},
): HybridUnit {
  return {
    id: unit.id,
    title: unit.title,
    ...(unit.domain && { domain: unit.domain }),
    ...(unit.primary_measure && { primary_measure: unit.primary_measure }),
    ...(unit.description !== undefined ? { description: unit.description } : {}),
    version: unit.version,
    status: unit.status,
    space: unit.space,
    params: unit.params,
    steps: unit.nodes.map(formatStep),
    output: unit.output,
    ...(unit.lineage !== undefined ? { lineage: unit.lineage } : {}),
    ...(include_assertions && unit.assertions !== undefined ? { assertions: unit.assertions } : {}),
    ...(include_assertions && unit.invariants !== undefined
      ? {
          invariants: unit.invariants.map((inv) =>
            inv.scope === "row" ? { ...inv, expr: formatLeaf(inv.expr) } : inv,
          ),
        }
      : {}),
  };
}
