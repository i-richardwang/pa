import {
  AggregateBodySchema,
  STEP_OPS,
  type AggregateBody,
  type CanonicalHybridStep,
  type CanonicalHybridUnit,
  type HybridDerivedCol,
  type HybridExpr,
  type HybridHorizonGuard,
  type HybridMeasure,
  type JoinStepOp,
} from "../protocol/hybrid_shape.ts";
import { syntax, unwrapJsonInput } from "./json_input.ts";
import { canonical, IDENT_RE, isRecord } from "../protocol/schema_primitives.ts";
import {
  formatExpr,
  formatTimeBinding,
  formatTimeExpr,
  parseExpr,
  parseTimeBinding,
  parseTimeExpr,
} from "./expr_parser.ts";
import type { OrderSpec } from "../protocol/schema_primitives.ts";
import {
  SAFE_RATIO_WHERE,
  validateUnit,
  withLegacyUnit,
  type AnalysisUnit,
  type CallArg,
  type CallNode,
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
import { KernelError, own, type KernelDiagnostic } from "../protocol/types.ts";

const TIME_KEYS = ["time", "at", "during", "latest_on_or_before"];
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
  call: ["group_by", "unit_id", "version", "args"],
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
          `计算字段「${name}」必须是 SQL 字符串或 { expr, title?, quantity?, value_unit? }`,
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

function splitGrouping(value: unknown, nodeId: string, field: string) {
  const items = typeof value === "string" ? [value] : value;
  if (!Array.isArray(items) || items.filter((x) => x === "group_by").length > 1)
    throw syntax(
      nodeId,
      `步骤「${nodeId}」的 ${field} 需要数组，至多包含一个 group_by`,
      '例如 ["group_by"]',
    );
  return { dynamic: items.includes("group_by"), items: items.filter((x) => x !== "group_by") };
}

function compileGroupBy(value: unknown, nodeId: string) {
  const { dynamic, items } = splitGrouping(value ?? [], nodeId, "by");
  return { group_by: items, ...(dynamic && { with_group_by: true as const }) };
}

function compileJoinOn(value: unknown, nodeId: string) {
  const { dynamic, items } = splitGrouping(value, nodeId, "on");
  return {
    on: compileJoinKeys(items, nodeId, "on"),
    ...(dynamic && { on_group_by: true as const }),
  };
}

function compileCallArg(value: unknown, nodeId: string): CallArg {
  if (value === null || typeof value === "number" || typeof value === "boolean")
    return { kind: "lit", value };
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

const SELECT_PLAIN_KEYS = ["column", "as", "title"];
const SELECT_COMPUTED_KEYS = ["as", "expr", "title", "quantity", "value_unit"];

function freshStepId(preferred: string, used: Set<string>): string {
  if (!used.has(preferred)) {
    used.add(preferred);
    return preferred;
  }
  for (let i = 2; ; i++) {
    const candidate = `${preferred}_${i}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}

/** Reserves every author-declared and author-referenced step id so synthetic ids never hijack one. */
function reservedStepIds(steps: readonly unknown[], output?: unknown): Set<string> {
  const used = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value) used.add(value);
  };
  add(output);
  for (const step of steps) {
    if (!isRecord(step)) continue;
    add(step.id);
    add(step.from);
    add(step.input);
    add(step.left);
    add(step.right);
    if (Array.isArray(step.inputs)) for (const ref of step.inputs) add(ref);
  }
  return used;
}

/** Mechanically expands a single-source aggregate body into canonical Hybrid steps. */
export function expandAggregateSteps(body: AggregateBody): CanonicalHybridStep[] {
  const { source, time, where, measures } = body;
  return [
    { id: "base", op: "scan", source, time },
    ...(where !== undefined
      ? [{ id: "filtered", op: "filter" as const, from: "base", where }]
      : []),
    {
      id: "result",
      op: "aggregate",
      from: where !== undefined ? "filtered" : "base",
      by: ["group_by"],
      measures,
    },
  ];
}

function parseAggregateBody(input: unknown): AggregateBody {
  const raw = unwrapJsonInput(input, "aggregate");
  const parsed = AggregateBodySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.path.join(".");
    const hint =
      path === "time"
        ? 'time 为必填时间绑定，例如 "at(clock)" 或 "during(start_of_year(clock), clock)"'
        : path.startsWith("measures")
          ? "measures 须至少包含 1 个结构化度量，每个度量显式声明 op（如 count、count_distinct、sum、avg、safe_ratio）"
          : "请检查 aggregate 的 source、time、where、measures 字段";
    throw syntax("", `aggregate 字段「${path || "(root)"}」不合法：${issue.message}`, hint);
  }
  return parsed.data;
}

function compileSelectStep(
  raw: Rec,
  id: string,
  base: { id: string; label?: string },
  used: Set<string>,
): GraphNode[] {
  const cols = need(
    alias(raw, id, ["cols", "columns"]),
    id,
    "cols",
    '写作 ["col", "col as alias"]、["group_by", "metric"] 或计算列对象 { "as": "new_col", "expr": "..." }',
  );
  if (!Array.isArray(cols))
    throw syntax(
      id,
      `步骤「${id}」的 cols 必须是数组`,
      '写作 ["col", "col as alias"]、["group_by", "metric"] 或计算列对象 { "as": "new_col", "expr": "..." }',
    );
  const { dynamic, items: columns } = splitGrouping(cols, id, "cols");
  const items: SelectItem[] = [];
  const derived: Record<string, DerivedColumn> = {};
  for (const c of columns) {
    if (typeof c === "string") {
      const m = /^\s*(\S+)(?:\s+as\s+(\S+))?\s*$/i.exec(c);
      if (!m)
        throw syntax(
          id,
          `选择列「${c}」格式不合法`,
          '写作 "col"、"col as alias" 或计算列对象 { "as": "new_col", "expr": "..." }',
        );
      items.push(m[2] ? { column: m[1]!, as: m[2] } : { column: m[1]! });
    } else if (isRecord(c) && "expr" in c) {
      if ("column" in c)
        throw syntax(
          id,
          `步骤「${id}」的 select 项不能同时指定 column 与 expr`,
          '保留列用 { "column": "...", "as"?: "...", "title"?: "..." }；计算输出列用 { "as": "...", "expr": "...", "title"?: "...", "quantity"?: "...", "value_unit"?: ... }',
        );
      rejectUnknown(c, SELECT_COMPUTED_KEYS, id, `步骤「${id}」的计算输出列`);
      const as = c.as;
      if (typeof as !== "string" || !IDENT_RE.test(as) || as === "group_by")
        throw syntax(
          id,
          `步骤「${id}」的计算输出列缺少合法的 as 列名`,
          '计算输出列必须指定小写 snake_case 的 as（且不能为 group_by），例如 { "as": "turnover_rate", "expr": "a / b" }',
        );
      if (c.expr === undefined || (typeof c.expr === "string" && !c.expr.trim()))
        throw syntax(
          id,
          `步骤「${id}」的计算输出列「${as}」缺少有效 expr`,
          '写作 { "as": "new_col", "expr": "a / b" }',
        );
      if (Object.hasOwn(derived, as))
        throw syntax(
          id,
          `步骤「${id}」的 cols 中计算列「${as}」重复`,
          "请为每个计算输出列指定唯一的 as 列名",
        );
      const { as: _as, expr: rawExpr, ...meta } = c;
      derived[as] = { ...meta, expr: leafExpr(rawExpr, id) } as DerivedColumn;
      items.push({ column: as });
    } else if (isRecord(c)) {
      rejectUnknown(c, SELECT_PLAIN_KEYS, id, `步骤「${id}」的选择列`);
      items.push(c as unknown as SelectItem);
    } else {
      items.push(c as SelectItem);
    }
  }
  if (!dynamic && items.length === 0)
    throw syntax(id, `步骤「${id}」的 cols 不能为空`, '至少保留一列，例如 ["group_by", "metric"]');
  const inputId = need(alias(raw, id, ["from", "input"]), id, "from", "填写上游步骤 id") as string;
  if (Object.keys(derived).length > 0) {
    const deriveId = freshStepId(`${id}_derive`, used);
    return [
      { id: deriveId, op: "derive", input: inputId, columns: derived },
      {
        ...base,
        op: "select",
        input: deriveId,
        columns: items,
        ...(dynamic && { pass_group_by: true as const }),
      },
    ];
  }
  return [
    {
      ...base,
      op: "select",
      input: inputId,
      columns: items,
      ...(dynamic && { pass_group_by: true as const }),
    },
  ];
}

function parseStepHeader(raw: unknown, index: number) {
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
  return { raw, id, op, family, base };
}

function compileStep(
  raw: Rec,
  id: string,
  op: unknown,
  family: string,
  base: { id: string; label?: string },
): GraphNode {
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
        ...(raw.group_by !== undefined && { group_by: raw.group_by as CallNode["group_by"] }),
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
export function compileHybridSteps(raw: unknown, output?: unknown): GraphNode[] {
  const steps = unwrapJsonInput(raw, "steps");
  if (!Array.isArray(steps) || !steps.length)
    throw syntax(
      "",
      "steps 必须是非空数组",
      '写作 "steps": [{ "id": "base", "op": "scan", ... }, ...]',
    );
  const used = reservedStepIds(steps, output);
  const nodes: GraphNode[] = [];
  const diagnostics: KernelDiagnostic[] = [];
  steps.forEach((step, i) => {
    try {
      const header = parseStepHeader(step, i);
      if (header.family === "select")
        nodes.push(...compileSelectStep(header.raw, header.id, header.base, used));
      else nodes.push(compileStep(header.raw, header.id, header.op, header.family, header.base));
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
  "aggregate",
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

/** Compiles Strict-Op Hybrid (`steps`, `aggregate`) or a raw `AnalysisUnit` (`nodes`). */
export function compileHybridUnit(input: unknown): AnalysisUnit {
  const raw = unwrapJsonInput(input, "query");
  if (!isRecord(raw))
    throw syntax("", "分析单元必须是 JSON 对象", '写作 { "title": "...", "steps": [...] }');
  rejectUnknown(raw, UNIT_KEYS, "", "分析单元");
  const sources = (["steps", "nodes", "aggregate"] as const).filter(
    (key) => raw[key] !== undefined,
  );
  if (sources.length === 0)
    throw syntax(
      "",
      "分析单元缺少计算定义（steps 或 aggregate）",
      '写作 "steps": [{ "id": "base", "op": "scan", ... }]，或使用单源 aggregate 简写',
    );
  if (sources.length > 1)
    throw syntax(
      "",
      `分析单元同时给出了 ${sources.join(" 与 ")}`,
      "steps、nodes、aggregate 互斥，只能提供其中一项",
    );
  if (raw.aggregate !== undefined && raw.output !== undefined)
    throw syntax(
      "",
      "aggregate 简写不支持指定 output",
      "删除 output 字段（简写会自动确定输出步骤）",
    );
  const nodes =
    raw.steps !== undefined
      ? compileHybridSteps(raw.steps, raw.output)
      : raw.aggregate !== undefined
        ? compileHybridSteps(expandAggregateSteps(parseAggregateBody(raw.aggregate)))
        : raw.nodes;
  if (Array.isArray(nodes) && nodes.some((n) => isRecord(n) && "legacy_unit" in n))
    throw syntax("", "legacy_unit 仅用于读取历史定义", "请在度量上声明 value_unit");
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

export function formatCallArg(arg: CallArg) {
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

const formatKeys = (keys: JoinKeyPair[]) =>
  keys.map((p) => (p.left === p.right ? p.left : `${p.left} = ${p.right}`));

const formatBinding = (time: TimeBinding) =>
  textOr(
    time,
    () => formatTimeBinding(time),
    (s) => parseTimeBinding(s),
  );

function formatDerived(columns: Record<string, DerivedColumn>) {
  return mapValues(columns, (d): HybridDerivedCol => {
    const expr = formatLeaf(d.expr);
    if (
      d.title === undefined &&
      d.quantity === undefined &&
      !d.value_unit &&
      typeof expr === "string"
    )
      return expr;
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

export function formatHybridStep(authored: GraphNode): CanonicalHybridStep {
  const node = withLegacyUnit(authored);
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
        by: [...(node.with_group_by ? ["group_by"] : []), ...node.group_by],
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
        ...(node.group_by !== undefined && { group_by: node.group_by }),
        ...(Object.keys(node.args).length && { args: mapValues(node.args, formatCallArg) }),
      };
    case "filter":
      return { ...base, op: "filter", from: node.input, where: formatLeaf(node.predicate) };
    case "select":
      return {
        ...base,
        op: "select",
        from: node.input,
        cols: [
          ...(node.pass_group_by ? ["group_by"] : []),
          ...node.columns.map((c) =>
            c.title !== undefined
              ? { ...c, title: c.title }
              : c.as !== undefined
                ? `${c.column} as ${c.as}`
                : c.column,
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
        on: [...(node.on_group_by ? ["group_by"] : []), ...formatKeys(node.on)],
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
        by: [...(node.with_group_by ? ["group_by"] : []), ...node.group_by],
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

type HybridInvariant = (Omit<RowInvariant, "expr"> & { expr: HybridExpr }) | TableInvariant;

/**
 * Canonical Strict-Op Hybrid view of a unit; `compileHybridUnit` inverts it exactly. Published
 * cards omit `assertions`: their expected values were recorded under the author's scope.
 */
export function formatHybridUnit(
  unit: AnalysisUnit,
  { include_assertions = true }: { include_assertions?: boolean } = {},
): CanonicalHybridUnit & { assertions?: RegressionAssertion[]; invariants?: HybridInvariant[] } {
  return {
    id: unit.id,
    title: unit.title,
    ...(unit.domain && { domain: unit.domain }),
    ...(unit.primary_measure && { primary_measure: unit.primary_measure }),
    ...(unit.description !== undefined ? { description: unit.description } : {}),
    version: unit.version,
    status: unit.status,
    space: unit.space,
    ...(unit.params.length && { params: unit.params }),
    steps: unit.nodes.map(formatHybridStep),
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
