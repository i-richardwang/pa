import {
  ExprSchema,
  exprColumns,
  leafColumns,
  measureLeaves,
  nodeInputs,
  primaryInput,
} from "./ir.ts";
import type {
  AnalysisUnit,
  AttachSurvivalNode,
  CallNode,
  DeriveNode,
  Expr,
  JoinKeyPair,
  JoinNode,
  MeasureSpec,
  OrderSpec,
  ParamDef,
  SelectNode,
  SurveySummarizeNode,
  WindowExpr,
  WindowNode,
} from "./ir.ts";
import type { HorizonGuard, TimeBinding, TimeExpr, TimeUnit } from "./temporal.ts";
import { CLOCK_LABEL, type CheckedGraph, type CheckedNode } from "./type_checker.ts";
import {
  own,
  type CaliberCard,
  type CaliberFormulaRef,
  type CaliberMetricItem,
  type CaliberStage,
  type ExecutionMeta,
  type NarrativeReport,
  type RelationType,
  type Scalar,
} from "./types.ts";
import { filterExpression, type ViewFilter } from "./view_filter.ts";

const UNIT_TEXT: Record<TimeUnit, string> = { day: "天", month: "个月", year: "年" };

export interface NarrationNames {
  reader?: boolean;
  column: (name: string) => string;
  param: (name: string) => string;
}

export const rawNames: NarrationNames = {
  column: (name) => `「${name}」`,
  param: (name) => `参数「${name}」`,
};

type Titled = Record<string, { title?: string }>;

/** Business names; a folded helper column renders as its title with the inlined formula. */
function namesFor(
  scopes: Titled[],
  params: ParamDef[],
  folded: Map<string, string> = new Map(),
): NarrationNames {
  const defs = new Map(params.map((p) => [p.name, p]));
  return {
    column: (name) =>
      name === CLOCK_LABEL
        ? "「观察时点」"
        : (folded.get(name) ??
          `「${scopes.map((c) => own(c, name)).find((c) => c)?.title ?? name}」`),
    param: (name) => `参数「${defs.get(name)?.title ?? name}」`,
  };
}

function shiftText(base: string, amount: number, unit: TimeUnit): string {
  if (amount === 0) return base;
  return `${base}${amount < 0 ? "前" : "后"} ${Math.abs(amount)} ${UNIT_TEXT[unit]}`;
}

export function renderTime(t: TimeExpr, n: NarrationNames = rawNames): string {
  switch (t.kind) {
    case "clock":
      return "观察时点";
    case "start_of_year":
      return `${renderTime(t.of, n)}所在年初`;
    case "end_of_year":
      return `${renderTime(t.of, n)}所在年末`;
    case "start_of_month":
      return `${renderTime(t.of, n)}所在月初`;
    case "end_of_month":
      return `${renderTime(t.of, n)}所在月末`;
    case "shift":
    case "shift_event":
      return shiftText(renderTime(t.of, n), t.amount, t.unit);
    case "event_col":
      return n.column(t.column);
    case "literal_date":
    case "literal_month":
      return t.value;
    case "literal_year":
      return `${t.value} 年`;
    case "param_ref":
      return n.param(t.param);
  }
}

export function renderBinding(b: TimeBinding, n: NarrationNames = rawNames): string {
  switch (b.mode) {
    case "at":
      return `取${renderTime(b.point, n)}当期`;
    case "during":
      return `取${renderTime(b.from, n)}至${renderTime(b.to, n)}期间`;
    case "latest_on_or_before":
      return `取不晚于${renderTime(b.point, n)}的最近一期`;
    case "all_history":
      return "取全部历史";
  }
}

const literal = (v: Scalar) => (typeof v === "string" ? `“${v}”` : String(v));

export function renderExpr(e: Expr, n: NarrationNames = rawNames): string {
  const r = (x: Expr) => renderExpr(x, n);
  switch (e.kind) {
    case "lit":
      return e.value === null ? "空值" : literal(e.value);
    case "col":
      return n.column(e.name);
    case "param":
      return n.param(e.name);
    case "binary": {
      if (n.reader && e.op === "eq" && e.left.kind === "col" && e.right.kind === "lit") {
        const raw = n.column(e.left.name);
        const title = raw.startsWith("「") && raw.endsWith("」") ? raw.slice(1, -1) : raw;
        const value = e.right.value;
        if (typeof value === "boolean") {
          const stem = title.startsWith("是否属于")
            ? title.slice(4)
            : title.startsWith("是否")
              ? title.slice(2)
              : title;
          return value ? stem : `${title.startsWith("是否属于") ? "不含" : "非"}${stem}`;
        }
        if (title.startsWith("是否属于") && (value === "是" || value === "否"))
          return `${value === "是" ? "" : "不含"}${title.slice(4)}`;
        if (title.startsWith("是否") && (value === "是" || value === "否"))
          return `${value === "是" ? "" : "非"}${title.slice(2)}`;
      }
      const text: Record<string, string> = {
        "+": "+",
        "-": "-",
        "*": "×",
        "/": "÷",
        safe_div: "÷",
        eq: "等于",
        neq: "不等于",
        gt: "大于",
        gte: "不小于",
        lt: "小于",
        lte: "不大于",
        and: "且",
        or: "或",
      };
      const arithmetic = (x: Expr) =>
        x.kind === "binary" && ["+", "-", "*", "/", "safe_div"].includes(x.op);
      const side = (x: Expr) => (arithmetic(x) && arithmetic(e) ? `（${r(x)}）` : r(x));
      const body = `${side(e.left)} ${text[e.op]} ${side(e.right)}`;
      return e.op === "or" ? `（${body}）` : body;
    }
    case "unary":
      if (e.op === "not") return `非（${r(e.arg)}）`;
      return `${r(e.arg)}${e.op === "is_null" ? "为空" : "不为空"}`;
    case "in_set":
      return `${r(e.arg)}属于 {${e.values.map(r).join("、")}}`;
    case "contains":
      return `${r(e.arg)}包含 ${r(e.value)}`;
    case "case_when":
      if (
        n.reader &&
        e.branches.length === 1 &&
        (!e.else || (e.else.kind === "lit" && e.else.value === null))
      ) {
        const { when, result } = e.branches[0]!;
        if (when.kind === "unary" && when.op === "is_not_null")
          return `${r(result)}（无有效基数时为空）`;
      }
      return `按条件取值（${e.branches.map((b) => `当 ${r(b.when)} 时取 ${r(b.result)}`).join("；")}${e.else ? `；否则取 ${r(e.else)}` : ""}）`;
    case "coalesce":
      if (n.reader && e.args.length === 2 && e.args[1]?.kind === "lit" && e.args[1].value === 0)
        return r(e.args[0]!);
      return `依次取首个非空值（${e.args.map(r).join("、")}）`;
    case "date_diff":
      return `${r(e.from)}至${r(e.to)}的${UNIT_TEXT[e.unit]}数`;
    case "date_trunc":
      return `${r(e.arg)}所在${e.unit === "month" ? "月" : "年"}`;
    case "extract":
      return `${r(e.arg)}的${e.part === "year" ? "年份" : "月份"}`;
    case "time_eval":
      return renderTime(e.time, n);
  }
}

export function renderMeasure(m: MeasureSpec, n: NarrationNames = rawNames): string {
  if (m.op === "safe_ratio")
    return `${renderMeasure(m.numerator, n)} ÷ ${renderMeasure(m.denominator, n)}（分母为 0 时记为空）`;
  const where = m.where ? `满足 ${renderExpr(m.where, n)} 的` : "";
  const col = (c?: string) => (c ? n.column(c) : "");
  switch (m.op) {
    case "count":
      return m.column ? `${where}${col(m.column)}非空计数` : `${where}记录数`;
    case "count_distinct":
      return `${where}${col(m.column)}去重计数`;
    case "sum":
      return `${where}${col(m.column)}合计`;
    case "avg":
      return `${where}${col(m.column)}平均值`;
    case "min":
      return `${where}${col(m.column)}最小值`;
    case "max":
      return `${where}${col(m.column)}最大值`;
    case "quantile":
      return m.quantile === 0.5
        ? `${where}${col(m.column)}中位数`
        : `${where}${col(m.column)}的 P${Math.round(m.quantile * 100)} 分位数`;
    case "corr":
      return `${where}${col(m.column)}与${col(m.column_b)}的相关系数`;
  }
}

/** Plain-language window function; ordered aggregates default to a running frame in SQL. */
function windowText(node: WindowNode, w: WindowExpr, n: NarrationNames): string {
  const col = w.column ? n.column(w.column) : "";
  const copied = w.fn === "first_value" || w.fn === "last_value";
  const frame = w.frame ?? (copied || !node.order_by.length ? "partition" : "running");
  const span = frame === "running" ? "（从组内第一行累计到当前行）" : "（整组）";
  switch (w.fn) {
    case "row_number":
      return "组内行序号（1, 2, 3…）";
    case "rank":
      return "组内排名（并列同名次，其后跳号）";
    case "dense_rank":
      return "组内排名（并列同名次，其后不跳号）";
    case "lag":
      return `向前第 ${w.offset ?? 1} 行的${col}`;
    case "lead":
      return `向后第 ${w.offset ?? 1} 行的${col}`;
    case "first_value":
      return `组内首行的${col}`;
    case "last_value":
      return frame === "running" ? `当前行的${col}` : `组内末行的${col}`;
    case "sum":
      return `${col}合计${span}`;
    case "avg":
      return `${col}平均值${span}`;
    case "min":
      return `${col}最小值${span}`;
    case "max":
      return `${col}最大值${span}`;
    case "count":
      return `${col ? `${col}非空` : "记录"}计数${span}`;
  }
}

const orderText = (o: OrderSpec[], n: NarrationNames) =>
  o.map((x) => `${n.column(x.column)}${x.direction === "asc" ? "升序" : "降序"}`).join("、");

const JOIN_TEXT = {
  inner: "内关联",
  full: "全外关联",
  left: "左关联",
  semi: "仅保留在",
  anti: "剔除在",
} as const;

const keysText = (keys: JoinKeyPair[], n: NarrationNames) =>
  keys
    .map((p) =>
      p.left === p.right ? n.column(p.left) : `${n.column(p.left)}=${n.column(p.right)}`,
    )
    .join("、");

export function renderJoinHead(node: JoinNode, rightTitle: string, n: NarrationNames): string {
  const keys = node.on.length ? `按${keysText(node.on, n)}匹配` : "按观察时点对齐";
  if (node.join_type === "semi" || node.join_type === "anti")
    return `${JOIN_TEXT[node.join_type]}「${rightTitle}」中存在的记录（${keys}）`;
  return `${JOIN_TEXT[node.join_type]}「${rightTitle}」（${keys}）`;
}

function attributionText(node: JoinNode, L: RelationType, R: RelationType): string {
  const a = node.org_attribution;
  if (!a) return "";
  if (a.mode === "left") return `；组织归属以左侧「${L.org_context ?? "左侧"}」口径为准`;
  if (a.mode === "right") return `；组织归属以右侧「${R.org_context ?? "右侧"}」口径为准`;
  return `；组织归属显式指定为「${a.context_label}」（字段「${a.org_column}」）`;
}

function titleOf(c: CheckedNode | undefined): string {
  if (!c) return "";
  if (c.node.label) return c.node.label;
  if (c.scan) return c.scan.source.title;
  return c.node.id;
}

/** Viewer scope, pseudonymization and PII withholding applied at a source read. */
function governanceText(c: CheckedNode): string[] {
  const plan = c.scan!;
  const parts: string[] = [];
  if (plan.rls.kind === "scoped") {
    const grants = [
      ...plan.rls.orgs.map((o) => `组织「${o}」`),
      ...plan.rls.dept_paths.map((p) => `部门子树 ${p}`),
    ];
    parts.push(
      `按查看者权限限定为${grants.length ? grants.join("、") : "（无授权范围，结果为空）"}`,
    );
  } else if (plan.rls.kind === "all") parts.push("查看者拥有全部组织权限");
  if (plan.projected.some((p) => p.pseudonym))
    parts.push("个人标识已在读取边界做会话级不可逆假名化，仅用于关联、去重与计数");
  if (c.type.layer === "entity" && c.type.withheld_pii.length) parts.push("实名字段已按权限移除");
  return parts;
}

function scanStep(g: CheckedGraph, c: CheckedNode, time: TimeBinding): string {
  const src = c.scan!.source;
  const n = namesFor([c.type.columns], g.param_defs);
  const parts = [`读取「${src.title}」：${renderBinding(time, n)}的记录`];
  if (src.default_predicate) parts.push(`默认纳入规则：${renderExpr(src.default_predicate, n)}`);
  return [...parts, ...governanceText(c)].join("；");
}

function cubeText(groupBy: string[], measures: Record<string, MeasureSpec>, n: NarrationNames) {
  const groups = groupBy.filter((x) => x !== CLOCK_LABEL);
  const head = groups.length ? `按${groups.map(n.column).join("、")}分组汇总` : "整体汇总";
  const body = Object.entries(measures).map(
    ([k, m]) => `「${m.title ?? k}」= ${renderMeasure(m, n)}`,
  );
  return `${head}：${body.join("；")}`;
}

function derivedText(columns: DeriveNode["columns"], n: NarrationNames): string {
  return Object.entries(columns)
    .map(([k, d]) => `「${d.title ?? k}」= ${renderExpr(d.expr, n)}`)
    .join("；");
}

function surveyStep(g: CheckedGraph, c: CheckedNode, node: SurveySummarizeNode): string {
  const src = c.scan!.source;
  const derived = node.answer_derive ?? {};
  const n = namesFor([derived, src.columns, c.type.columns], g.param_defs);
  const parts = [
    `汇总强匿名问卷「${src.title}」：${renderBinding(node.time, n)}的答卷`,
    ...governanceText(c),
  ];
  if (node.where) parts.push(`仅统计 ${renderExpr(node.where, n)} 的答卷`);
  if (Object.keys(derived).length) parts.push(`作答换算：${derivedText(derived, n)}`);
  parts.push(cubeText(node.group_by, node.measures, n));
  const k = c.type.layer === "cohort" ? c.type.k_anonymity : 0;
  const guard = k ? `，答卷数少于 ${k} 的单元格在汇总出口即隐藏` : "";
  parts.push(`答卷明细不离开本步骤${guard}，不可与个人身份关联`);
  return parts.join("；");
}

function horizonStep(
  c: CheckedNode,
  g: HorizonGuard,
  meta: ExecutionMeta | undefined,
  rightTitle: string,
): string {
  const span = `${g.amount} ${UNIT_TEXT[g.unit]}`;
  const base = `观测截止取观察时点与「${rightTitle}」数据水位线${c.join?.horizon?.watermark ? `（${c.join.horizon.watermark}）` : ""}中较早者`;
  if (g.policy === "flag_immature")
    return `右删失标记：观测期未满 ${span}的样本标记在「${c.join?.horizon?.flag}」（${base}）`;
  if (!meta) return `右删失保护：自动排除观测期未满 ${span}的未成熟样本（${base}）`;
  const counts = meta.censored_counts.filter((x) => x.node_id === c.node.id);
  const total = counts.reduce((sum, x) => sum + (x.count ?? 0), 0);
  const k = c.type.layer === "entity" ? c.type.k_guard?.k : undefined;
  const hidden = counts.some((x) => x.suppressed) ? `；少于 ${k} 条未成熟样本已隐藏` : "";
  return `右删失保护：已自动排除观测期未满 ${span}的 ${total} 条未成熟样本${hidden}（${base}）`;
}

function attachStep(
  g: CheckedGraph,
  c: CheckedNode,
  node: AttachSurvivalNode,
  meta: ExecutionMeta | undefined,
): string[] {
  const src = c.scan!.source;
  const n = namesFor([c.type.columns, src.columns], g.param_defs);
  const extra = node.extra_on?.length ? `，并按${keysText(node.extra_on, n)}对齐` : "";
  const head = `按${n.column(node.entity_col)}逐人补充全局存续流「${src.title}」（${renderBinding(node.time, n)}的状态${extra}）：存续流不做组织裁剪、不带入任何其他组织属性，仅补充已授权队列的去向`;
  return node.horizon_guard ? [head, horizonStep(c, node.horizon_guard, meta, src.title)] : [head];
}

function selectText(c: CheckedNode, node: SelectNode, n: NarrationNames, final: boolean): string {
  const input = Object.keys(c.input_types[0]?.columns ?? {});
  const covers = input.every((col) => node.columns.some((x) => x.column === col));
  const cols = node.columns.map((col) =>
    col.as && col.as !== col.column
      ? final && covers
        ? `${n.column(col.column)}→「${col.title ?? col.as}」`
        : `${n.column(col.column)}（重命名为「${col.title ?? col.as}」）`
      : n.column(col.column),
  );
  return `${final && covers ? "输出字段" : "保留输出字段"}：${cols.join("、")}`;
}

function nodeSteps(
  g: CheckedGraph,
  c: CheckedNode,
  byId: Map<string, CheckedNode>,
  meta: ExecutionMeta | undefined,
  folded: Map<string, string>,
): string[] {
  const node = c.node;
  const label = node.label ? `【${node.label}】` : "";
  const n = namesFor(
    c.input_types.map((t) => t.columns),
    g.param_defs,
    folded,
  );
  switch (node.op) {
    case "scan":
      return [`${label}${scanStep(g, c, node.time)}`];
    case "survey_summarize":
      return [`${label}${surveyStep(g, c, node)}`];
    case "attach_survival": {
      const [head, ...rest] = attachStep(g, c, node, meta);
      return [`${label}${head}`, ...rest];
    }
    case "filter":
      return [`${label}筛选：${renderExpr(node.predicate, n)}`];
    case "select":
      return [`${label}${selectText(c, node, n, !node.label && c === g.output)}`];
    case "derive":
      return [`${label}计算字段：${derivedText(node.columns, n)}`];
    case "dedupe":
      return [
        `${label}按${node.partition_by.map(n.column).join("、")}去重，${node.order_by.length ? `按${orderText(node.order_by, n)}排序后` : ""}保留${node.keep === "first" ? "第一条" : "最后一条"}`,
      ];
    case "join": {
      const [L, R] = c.input_types as [RelationType, RelationType];
      const right = byId.get(node.right);
      const rightTitle = titleOf(right?.alias_of ? byId.get(right.alias_of) : right);
      const steps = [
        `${label}${renderJoinHead(node, rightTitle, n)}${attributionText(node, L, R)}`,
      ];
      if (node.horizon_guard) steps.push(horizonStep(c, node.horizon_guard, meta, rightTitle));
      return steps;
    }
    case "window": {
      const part = node.partition_by.length
        ? `按${node.partition_by.map(n.column).join("、")}分组`
        : "全体记录";
      const order = node.order_by.length ? `，按${orderText(node.order_by, n)}排序` : "";
      const fns = Object.entries(node.functions).map(
        ([k, w]) => `「${w.title ?? k}」= ${windowText(node, w, n)}`,
      );
      return [`${label}组内计算（${part}${order}）：${fns.join("；")}`];
    }
    case "aggregate":
      return [`${label}${cubeText(node.group_by, node.measures, n)}`];
    case "union":
      return [
        `${label}合并 ${node.inputs.length} 个分支（${node.mode === "all" ? "保留重复" : "去重"}）`,
      ];
    case "sort_limit":
      return [
        `${label}按${orderText(node.order_by, n)}排序${node.limit ? `，取前 ${node.limit} 条` : ""}`,
      ];
    case "transform_plugin":
      return [
        `${label}交由宿主插件「${node.plugin_id}」处理，输出 ${Object.values(node.output_schema)
          .map((s) => `「${s.title}」`)
          .join("、")}（沿用上游的隐私、敏感与匿名约束）`,
      ];
    case "call":
      return [];
  }
}

function measureColumns(m: MeasureSpec): string[] {
  return measureLeaves(m).flatMap((l) => [
    ...leafColumns(l),
    ...(l.where ? exprColumns(l.where) : []),
  ]);
}

/**
 * An unlabelled helper `derive` whose columns feed only the next `aggregate` / `derive` and never
 * reach the output is narrated inline in that consumer.
 */
function foldable(g: CheckedGraph, c: CheckedNode, next: CheckedNode | undefined): boolean {
  const node = c.node;
  if (node.op !== "derive" || node.label || !next || next.origin?.call_id !== c.origin?.call_id)
    return false;
  const consumer = next.node;
  if (primaryInput(consumer) !== node.id) return false;
  const readers = g.nodes.filter(
    (x) => x.alias_of === node.id || nodeInputs(x.node).includes(node.id),
  );
  const refs =
    consumer.op === "aggregate"
      ? [...consumer.group_by, ...Object.values(consumer.measures).flatMap(measureColumns)]
      : consumer.op === "derive"
        ? Object.values(consumer.columns).flatMap((d) => exprColumns(d.expr))
        : [];
  const helpers = Object.keys(node.columns);
  return (
    readers.length === 1 && helpers.every((h) => refs.includes(h) && !own(g.output.type.columns, h))
  );
}

function argText(args: CallNode["args"]): string {
  const entries = Object.entries(args);
  if (!entries.length) return "";
  return `（参数：${entries
    .map(([k, v]) => {
      if (v.kind === "dimensions") return `${k} = [${v.columns.join("、") || "整体"}]`;
      const asExpr = ExprSchema.safeParse(v);
      return `${k} = ${asExpr.success ? renderExpr(asExpr.data) : renderTime(v as TimeExpr)}`;
    })
    .join("，")}）`;
}

export interface NarrateOptions {
  diff_from_certified?: string;
  metric_contexts?: Record<string, string>;
  active_filters?: ViewFilter[];
  /** Formulas captured before view filters are pushed through call boundaries. */
  metric_formulas?: CaliberMetricItem[];
}

interface Formula {
  formula: string;
  refs: CaliberFormulaRef[];
}

/** Follow column lineage, stopping at each call alias. Only its capsule descends into the callee. */
export function caliberMetrics(g: CheckedGraph): CaliberMetricItem[] {
  const byId = new Map(g.nodes.map((c) => [c.node.id, c]));
  const cache = new Map<string, Formula>();
  function trace(id: string, key: string): Formula {
    const token = `${id}.${key}`;
    const cached = cache.get(token);
    if (cached) return cached;
    const result = describe(byId.get(id)!, key);
    cache.set(token, result);
    return result;
  }
  function describe(c: CheckedNode, key: string): Formula {
    const node = c.node;
    const title = own(c.type.columns, key)?.title ?? key;
    const plain = (formula: string): Formula => ({ formula, refs: [] });
    if (c.alias_of && c.callee) {
      const origin = c.callee;
      const child = trace(c.alias_of, key);
      const { unit_id, version, status, title } = origin;
      const overall = Object.values(origin.args).some(
        (arg) => arg.kind === "dimensions" && !arg.columns.length,
      );
      const qualifier = overall ? "（整体）" : "";
      return {
        formula: `「${title}」${qualifier}`,
        refs: [
          {
            unit_id,
            version,
            status,
            title,
            summary:
              overall && !child.formula.includes("（整体）")
                ? `${child.formula}（整体）`
                : child.formula,
            ...(child.refs.length && { children: child.refs }),
          },
        ],
      };
    }
    if (node.op === "select") {
      const source = node.columns.find((item) => (item.as ?? item.column) === key);
      if (source) return trace(node.input, source.column);
    }
    if (node.op === "join") {
      const right = c.join?.right_columns.find((x) => x.to === key);
      return right ? trace(node.right, right.from) : trace(node.left, key);
    }
    if (node.op === "union") {
      const inputs = node.inputs.map((id) => trace(id, key));
      return {
        formula: [...new Set(inputs.map((i) => i.formula))].join(" 或 "),
        refs: inputs.flatMap((i) => i.refs),
      };
    }
    const scopes: Titled[] = c.input_types.map((t) => t.columns);
    if (node.op === "survey_summarize")
      scopes.push(node.answer_derive ?? {}, c.scan!.source.columns);
    const names = namesFor(scopes, g.param_defs);
    const refs = new Map<string, CaliberFormulaRef>();
    const addRef = (ref: CaliberFormulaRef) => {
      const k = JSON.stringify([ref.unit_id, ref.version, ref.title, ref.summary]);
      if (!refs.has(k)) refs.set(k, ref);
    };
    const reader: NarrationNames = {
      ...names,
      reader: true,
      column(name) {
        if (!("input" in node) || own(c.input_types[0]!.columns, name)?.role !== "measure")
          return names.column(name);
        const upstream = trace(node.input, name);
        for (const ref of upstream.refs) addRef(ref);
        if (upstream.refs.length || names.column(name) === `「${name}」`) return upstream.formula;
        return names.column(name);
      },
    };
    const computed = (formula: string) => ({ formula, refs: [...refs.values()] });
    if (node.op === "aggregate" || node.op === "survey_summarize") {
      const m = own(node.measures, key);
      if (m) return computed(renderMeasure(m, reader));
    }
    if (node.op === "derive") {
      const d = own(node.columns, key);
      if (d) return computed(renderExpr(d.expr, reader));
    }
    if (node.op === "window") {
      const w = own(node.functions, key);
      if (w) return computed(windowText(node, w, reader));
    }
    if ("input" in node && node.op !== "transform_plugin") return trace(node.input, key);
    return plain(`「${title}」`);
  }
  return g.output_columns
    .filter((col) => col.role === "measure")
    .map(({ key, title }) => {
      const displayTitle = title === key && key === g.unit.primary_measure ? g.unit.title : title;
      const traced = trace(g.unit.output, key);
      // Unwrap a single outer view-level call so the reader sees the metric's real formula
      // rather than a tautology like "YTD 入职率 = 「YTD 入职率」".
      if (
        traced.refs.length === 1 &&
        (traced.formula === `「${traced.refs[0]!.title}」` ||
          traced.formula === `「${traced.refs[0]!.title}」（整体）` ||
          traced.formula === `「${displayTitle}」` ||
          traced.formula === `「${displayTitle}」（整体）`)
      ) {
        const only = traced.refs[0]!;
        return {
          key,
          title: displayTitle,
          formula: only.summary,
          refs: only.children ?? [],
        };
      }
      return {
        key,
        title: displayTitle,
        ...traced,
      };
    });
}

function caliberCard(
  g: CheckedGraph,
  meta: ExecutionMeta | undefined,
  options: NarrateOptions,
): CaliberCard {
  const scope = new Set<string>();
  const filters = new Set<string>();
  const notices = new Set<string>();
  const bindings = new Set<string>();
  const sources = new Set<string>();
  const tracking = new Set<string>();
  const addFilters = (expr: Expr, names: NarrationNames) => {
    if (expr.kind === "binary" && expr.op === "and") {
      addFilters(expr.left, names);
      addFilters(expr.right, names);
    } else filters.add(renderExpr(expr, names));
  };
  for (const c of g.nodes) {
    const node = c.node;
    const src = c.scan?.source;
    const n = {
      ...namesFor(src ? [src.columns] : c.input_types.map((t) => t.columns), g.param_defs),
      reader: true,
    };
    if (src && "time" in node) {
      sources.add(src.title);
      bindings.add(renderBinding(node.time, n));
      if (src.default_predicate) {
        const addScope = (expr: Expr) => {
          if (expr.kind === "binary" && expr.op === "and") {
            addScope(expr.left);
            addScope(expr.right);
          } else scope.add(renderExpr(expr, n));
        };
        addScope(src.default_predicate);
      }
      if (c.scan?.rls.kind === "scoped") notices.add(governanceText(c)[0]!);
    }
    if (node.op === "filter") addFilters(node.predicate, n);
    if (node.op === "survey_summarize") {
      if (node.where) addFilters(node.where, n);
      const k = c.scan!.k_anonymity;
      notices.add(
        k > 0
          ? `强匿名保护：仅按安全维度汇总，少于 ${k} 份答卷的结果隐藏，不关联个人身份`
          : "强匿名保护：仅按安全维度汇总，不关联个人身份",
      );
    }
    if (node.op === "dedupe")
      tracking.add(
        `按${node.partition_by.map(n.column).join("、")}去重，保留${node.keep === "first" ? "首条" : "末条"}记录`,
      );
    if (node.op === "attach_survival")
      tracking.add(`按${n.column(node.entity_col)}追踪${src!.title}`);
    if (node.op === "window")
      tracking.add(
        node.label ??
          `分组计算${Object.values(node.functions)
            .map((w) => windowText(node, w, n))
            .join("、")}`,
      );
    if (c.suppression?.min_support)
      notices.add(`非公开维度下，少于 ${c.suppression.min_support.k} 个样本的分组整行不展示`);
  }
  const active = options.active_filters ?? [];
  for (const f of active) {
    const src = g.nodes.find((c) => c.scan && own(c.scan.source.columns, f.column))?.scan?.source;
    addFilters(filterExpression(f), {
      ...namesFor(src ? [src.columns] : [], g.param_defs),
      reader: true,
    });
  }
  const out = g.output.type;
  if (meta?.suppressed_cell_count && out.layer === "cohort") {
    const thresholds = new Set(g.suppression.gates.map((gate) => gate.k));
    notices.add(
      `小样本保护：已隐藏 ${meta.suppressed_cell_count} 个单元格（k = ${[...thresholds].join("、") || out.k_anonymity}）`,
    );
  }
  for (const count of meta?.censored_counts ?? []) {
    if (!count.count && !count.suppressed) continue;
    const span = `${count.amount} ${UNIT_TEXT[count.unit]}`;
    notices.add(
      `${count.clock_label} 右删失保护：已排除观测未满 ${span} 的样本${count.suppressed ? "（数量因小样本保护隐藏）" : ` ${count.count} 条`}`,
    );
  }
  const contexts = options.metric_contexts ?? {};
  const orgs = new Set(Object.values(contexts));
  if (!orgs.size && out.org_context) orgs.add(out.org_context);
  const metrics = (options.metric_formulas ?? caliberMetrics(g)).map((m) => {
    const org = own(contexts, m.key);
    return orgs.size > 1 && org ? { ...m, org_context: org } : m;
  });
  const labels = g.clock.points.map((p) => p.label);
  const time =
    labels.length === 1 ? labels[0] : `${labels[0]} 至 ${labels.at(-1)}（${labels.length} 期）`;
  const groups = g.output_columns.filter((c) => c.role === "dimension").map((c) => c.title);
  const stages: CaliberStage[] = [
    { stage: "圈定对象", detail: `从${[...sources].join("、")}中选取符合统计范围的记录` },
    ...(tracking.size ? [{ stage: "追踪对比", detail: [...tracking].join("，") }] : []),
    {
      stage: "汇总计算",
      detail: `${groups.length ? `按${groups.join("、")}分组` : "整体"}计算${metrics.map((m) => m.title).join("、") || "结果"}`,
    },
  ];
  const diff = options.diff_from_certified ?? g.unit.lineage?.patch_summary?.join("，");
  return {
    ...(g.unit.status === "derived" && diff && { diff_highlight: diff }),
    metrics,
    ...((tracking.size || g.unit.status === "draft") && { exploration_stages: stages }),
    scope: [...scope],
    filters: [...filters],
    time_and_org: [
      `观察时点 ${time}`,
      ...bindings,
      ...(orgs.size ? [`组织归属按${[...orgs].join("、")}`] : []),
    ].join("，"),
    notices: [...notices],
    watermarks: Object.entries(meta?.effective_watermarks ?? g.effective_watermarks).map(
      ([id, through]) => ({ source: own(g.catalog.sources, id)?.title ?? id, through }),
    ),
  };
}

/** Deterministic plain-Chinese caliber narrative of a checked graph and optional run metadata. */
export function narrateGraph(
  g: CheckedGraph,
  meta?: ExecutionMeta,
  options: NarrateOptions = {},
): NarrativeReport {
  const byId = new Map(g.nodes.map((c) => [c.node.id, c]));
  const steps: string[] = [];
  const labels = g.clock.points.map((p) => p.label);
  steps.push(
    !g.clock.vectorized
      ? `观察时点：${labels[0]}`
      : g.output.type.clocked
        ? `按观察时点序列逐点独立计算：${labels.join("、")}（共 ${labels.length} 个时点）`
        : `该分析使用固定绝对时间口径，结果不随观察时点序列展开（请求时点：${labels.join("、")}）`,
  );
  let currentCall: string | undefined;
  let folded = new Map<string, string>();
  const visible = g.nodes.filter((c) => !c.alias_of);
  for (const [i, c] of visible.entries()) {
    if (c.node.op === "derive" && foldable(g, c, visible[i + 1])) {
      const n = namesFor([c.input_types[0]!.columns], g.param_defs, folded);
      for (const [k, d] of Object.entries(c.node.columns))
        folded.set(k, `「${d.title ?? k}」（${renderExpr(d.expr, n)}）`);
      continue;
    }
    const origin = c.origin;
    if (origin && origin.call_id !== currentCall) {
      steps.push(
        `调用${origin.status === "certified" ? "官方认证" : ""}口径《${origin.title} v${origin.version}》${argText(origin.args)}：`,
      );
    }
    currentCall = origin?.call_id;
    const prefix = origin ? "  · " : "";
    for (const s of nodeSteps(g, c, byId, meta, folded)) steps.push(`${prefix}${s}`);
    folded = new Map();
  }
  const out = g.output.type;
  if (out.layer === "cohort" && out.suppression_flags.length) {
    const hidden = meta ? `（本次隐藏 ${meta.suppressed_cell_count} 个单元格）` : "";
    steps.push(`隐私保护：支持样本数少于 ${out.k_anonymity} 的单元格自动隐藏${hidden}`);
  }
  const dropped = g.nodes.flatMap((c) => c.suppression?.min_support ?? []);
  if (dropped.length)
    steps.push(
      `隐私保护：按非公开维度分组时，支持样本数少于 ${Math.max(...dropped.map((d) => d.k))} 的分组整行不予展示`,
    );
  if (out.layer === "cohort" && out.from_anonymous)
    steps.push(
      "匿名隔离：问卷数据仅限安全维度切片与单次查询等值/枚举筛选，禁止与个人身份关联（多查询组合发布仍需由外部发布策略控制）",
    );
  const effective: Record<string, string> = {
    观察时点: labels.join("、"),
    数据版本: meta?.vintage ?? g.manifest.vintage,
  };
  for (const [source, mark] of Object.entries(meta?.effective_watermarks ?? g.effective_watermarks))
    effective[`「${own(g.catalog.sources, source)?.title ?? source}」数据截至`] = mark;
  return {
    title: g.unit.title,
    trust_badge: g.unit.status,
    ...(options.diff_from_certified ? { diff_from_certified: options.diff_from_certified } : {}),
    effective_dates: effective,
    caliber: caliberCard(g, meta, options),
    steps,
  };
}

/** One-line Chinese diff summary between a certified base and a derived unit. */
export function renderDiffSummary(
  base: Pick<AnalysisUnit, "title" | "version">,
  changes: string[],
  unchanged: number,
): string {
  const head = `基于《${base.title} v${base.version}》派生`;
  if (!changes.length) return `${head} · 口径与官方完全一致`;
  const count = changes.length === 1 ? "仅变更 1 处" : `共变更 ${changes.length} 处`;
  return `${head} · ${count}：${changes.join("；")}（其余 ${unchanged} 步口径与官方完全一致）`;
}
