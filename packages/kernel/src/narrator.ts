import { ExprSchema } from "./ir.ts";
import type {
  AnalysisUnit,
  CallNode,
  Expr,
  GraphNode,
  JoinNode,
  MeasureSpec,
  OrderSpec,
  ParamDef,
} from "./ir.ts";
import type { TimeBinding, TimeExpr, TimeUnit } from "./temporal.ts";
import {
  CLOCK_LABEL,
  type CheckedGraph,
  type CheckedNode,
  type RelationType,
} from "./type_checker.ts";
import type { ExecutionMeta, NarrativeReport, Scalar } from "./types.ts";

const UNIT_TEXT: Record<TimeUnit, string> = { day: "天", month: "个月", year: "年" };

export interface NarrationNames {
  column: (name: string) => string;
  param: (name: string) => string;
}

export const rawNames: NarrationNames = {
  column: (name) => `「${name}」`,
  param: (name) => `参数「${name}」`,
};

function namesFor(rels: RelationType[], params: ParamDef[]): NarrationNames {
  const defs = new Map(params.map((p) => [p.name, p]));
  return {
    column: (name) =>
      name === CLOCK_LABEL
        ? "「观察时点」"
        : `「${rels.find((r) => r.columns[name])?.columns[name]?.title ?? name}」`,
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
      return `按条件取值（${e.branches.map((b) => `当 ${r(b.when)} 时取 ${r(b.result)}`).join("；")}${e.else ? `；否则取 ${r(e.else)}` : ""}）`;
    case "coalesce":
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
        : `${where}${col(m.column)}的 P${Math.round((m.quantile ?? 0) * 100)} 分位数`;
    case "corr":
      return `${where}${col(m.column)}与${col(m.column_b)}的相关系数`;
    case "safe_ratio":
      return `${renderMeasure(m.numerator!, n)} ÷ ${renderMeasure(m.denominator!, n)}（分母为 0 时记为空）`;
  }
}

const orderText = (o: OrderSpec[], n: NarrationNames) =>
  o.map((x) => `${n.column(x.column)}${x.direction === "asc" ? "升序" : "降序"}`).join("、");

const JOIN_TEXT = { inner: "内关联", left: "左关联", semi: "仅保留在", anti: "剔除在" } as const;

export function renderJoinHead(node: JoinNode, rightTitle: string, n: NarrationNames): string {
  const keys = node.on.length
    ? `按${node.on.map((p) => (p.left === p.right ? n.column(p.left) : `${n.column(p.left)}=${n.column(p.right)}`)).join("、")}匹配`
    : "按观察时点对齐";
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

function scanStep(g: CheckedGraph, c: CheckedNode): string {
  const plan = c.scan!;
  const src = plan.source;
  const node = c.node as Extract<GraphNode, { op: "scan" }>;
  const n = namesFor([c.type], g.param_defs);
  const parts = [`读取「${src.title}」：${renderBinding(node.time, n)}的记录`];
  if (src.default_predicate) parts.push(`默认纳入规则：${renderExpr(src.default_predicate, n)}`);
  if (plan.rls.kind === "scoped") {
    const grants = [
      ...plan.rls.orgs.map((o) => `组织「${o}」`),
      ...plan.rls.dept_paths.map((p) => `部门子树 ${p}`),
    ];
    parts.push(
      `按查看者权限限定为${grants.length ? grants.join("、") : "（无授权范围，结果为空）"}`,
    );
  } else if (plan.rls.kind === "all") parts.push("查看者拥有全部组织权限");
  else
    parts.push(
      "全局在职存续状态流不做组织裁剪（不含任何其他组织属性），仅用于补充已授权队列的去向",
    );
  if (plan.projected.some((p) => p.pseudonym))
    parts.push("个人标识已在读取边界做会话级不可逆假名化，仅用于关联、去重与计数");
  if (c.type.withheld_pii.length) parts.push("实名字段已按权限移除");
  if (src.privacy_tier === "strict_anonymous")
    parts.push(
      `强匿名数据，仅可按${(src.safe_slice_dimensions ?? []).map((d) => n.column(d)).join("、")}切片`,
    );
  return parts.join("；");
}

function horizonStep(
  c: CheckedNode,
  node: JoinNode,
  meta: ExecutionMeta | undefined,
  rightTitle: string,
): string {
  const g = node.horizon_guard!;
  const span = `${g.amount} ${UNIT_TEXT[g.unit]}`;
  const base = `观测截止取观察时点与「${rightTitle}」数据水位线${c.join?.horizon?.watermark ? `（${c.join.horizon.watermark}）` : ""}中较早者`;
  if (g.policy === "flag_immature")
    return `右删失标记：观测期未满 ${span}的样本标记在「${c.join?.horizon?.flag}」（${base}）`;
  if (!meta) return `右删失保护：自动排除观测期未满 ${span}的未成熟样本（${base}）`;
  const total = meta.censored_counts
    .filter((x) => x.node_id === node.id)
    .reduce((sum, x) => sum + x.count, 0);
  return `右删失保护：已自动排除观测期未满 ${span}的 ${total} 条未成熟样本（${base}）`;
}

function nodeSteps(
  g: CheckedGraph,
  c: CheckedNode,
  byId: Map<string, CheckedNode>,
  meta: ExecutionMeta | undefined,
): string[] {
  const node = c.node;
  const label = node.label ? `【${node.label}】` : "";
  const n = namesFor(c.input_types, g.param_defs);
  switch (node.op) {
    case "scan":
      return [`${label}${scanStep(g, c)}`];
    case "filter":
      return [`${label}筛选：${renderExpr(node.predicate, n)}`];
    case "select":
      return [
        `${label}保留输出字段：${node.columns
          .map((col) =>
            col.as && col.as !== col.column
              ? `${n.column(col.column)}（重命名为「${col.title ?? col.as}」）`
              : n.column(col.column),
          )
          .join("、")}`,
      ];
    case "derive":
      return [
        `${label}计算字段：${Object.entries(node.columns)
          .map(([k, d]) => `「${d.title ?? k}」= ${renderExpr(d.expr, n)}`)
          .join("；")}`,
      ];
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
      if (node.horizon_guard) steps.push(horizonStep(c, node, meta, rightTitle));
      return steps;
    }
    case "window":
      return [
        `${label}窗口计算（${node.partition_by.length ? `按${node.partition_by.map(n.column).join("、")}分区` : "全体"}${node.order_by.length ? `，按${orderText(node.order_by, n)}排序` : ""}）：${Object.entries(
          node.functions,
        )
          .map(
            ([k, w]) =>
              `「${w.title ?? k}」= ${w.fn}${w.column ? `(${n.column(w.column)})` : "()"}`,
          )
          .join("；")}`,
      ];
    case "aggregate": {
      const groups = node.group_by.filter((x) => x !== CLOCK_LABEL);
      const head = groups.length ? `按${groups.map(n.column).join("、")}分组汇总` : "整体汇总";
      return [
        `${label}${head}：${Object.entries(node.measures)
          .map(([k, m]) => `「${m.title ?? k}」= ${renderMeasure(m, n)}`)
          .join("；")}`,
      ];
    }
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

function argText(args: CallNode["args"]): string {
  const entries = Object.entries(args);
  if (!entries.length) return "";
  return `（参数：${entries
    .map(([k, v]) => {
      const asExpr = ExprSchema.safeParse(v);
      return `${k} = ${asExpr.success ? renderExpr(asExpr.data) : renderTime(v as TimeExpr)}`;
    })
    .join("，")}）`;
}

/** Deterministic plain-Chinese caliber narrative of a checked graph and optional run metadata. */
export function narrateGraph(
  g: CheckedGraph,
  meta?: ExecutionMeta,
  options: { diff_from_certified?: string } = {},
): NarrativeReport {
  const byId = new Map(g.nodes.map((c) => [c.node.id, c]));
  const steps: string[] = [];
  const labels = g.clock.points.map((p) => p.label);
  steps.push(
    g.clock.vectorized
      ? `按观察时点序列逐点独立计算：${labels.join("、")}（共 ${labels.length} 个时点）`
      : `观察时点：${labels[0]}`,
  );
  let currentCall: string | undefined;
  for (const c of g.nodes) {
    if (c.alias_of) continue;
    const origin = c.origin;
    if (origin && origin.call_id !== currentCall) {
      steps.push(
        `调用${origin.status === "certified" ? "官方认证" : ""}口径《${origin.title} v${origin.version}》${argText(origin.args)}：`,
      );
    }
    currentCall = origin?.call_id;
    const prefix = origin ? "  · " : "";
    for (const s of nodeSteps(g, c, byId, meta)) steps.push(`${prefix}${s}`);
  }
  const out = g.output.type;
  if (out.has_support) {
    const hidden = meta ? `（本次隐藏 ${meta.suppressed_cell_count} 个单元格）` : "";
    steps.push(`隐私保护：支持样本数少于 ${out.k_anonymity} 的单元格自动隐藏${hidden}`);
  }
  if (out.strict_anonymous)
    steps.push("匿名隔离：问卷数据仅按安全维度切片，禁止与个人身份关联或做反向差分筛选");
  const effective: Record<string, string> = {
    观察时点: labels.join("、"),
    数据版本: meta?.vintage ?? g.manifest.vintage,
  };
  for (const [source, mark] of Object.entries(meta?.effective_watermarks ?? g.effective_watermarks))
    effective[`「${g.catalog.sources[source]?.title ?? source}」数据截至`] = mark;
  return {
    title: g.unit.title,
    trust_badge: g.unit.status,
    ...(options.diff_from_certified ? { diff_from_certified: options.diff_from_certified } : {}),
    effective_dates: effective,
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
