import { caliberCard, type NarrateOptions } from "./caliber_text.ts";
import { ExprSchema, exprColumns, measureColumns, nodeInputs, primaryInput } from "./ir.ts";
import type {
  AnalysisUnit,
  AttachSurvivalNode,
  CallNode,
  DeriveNode,
  JoinNode,
  MeasureSpec,
  SelectNode,
  SurveySummarizeNode,
} from "./ir.ts";
import type { ParamDef } from "../protocol/schema_primitives.ts";
import type { HorizonGuard, TimeBinding, TimeExpr } from "./temporal.ts";
import { CLOCK_LABEL } from "./expr_check.ts";
import type { CheckedGraph, CheckedNode } from "./check_context.ts";
import { own, type ExecutionMeta, type NarrativeReport } from "../protocol/types.ts";
import type { RelationType } from "./types.ts";
import {
  expertVoice,
  keysText,
  orderText,
  renderBinding,
  renderExpr,
  renderJoinHead,
  renderMeasure,
  renderTime,
  UNIT_TEXT,
  viewerScopeText,
  windowSpec,
  windowText,
  type Voice,
} from "./wording.ts";

export { caliberMetrics, type NarrateOptions } from "./caliber_text.ts";

type Titled = Record<string, { title?: string }>;

/** Business names; a folded helper column renders as its title with the inlined formula. */
function voiceFor(
  scopes: Titled[],
  params: ParamDef[],
  folded: Map<string, string> = new Map(),
): Voice {
  const defs = new Map(params.map((p) => [p.name, p]));
  return expertVoice({
    column: (name) =>
      name === CLOCK_LABEL
        ? "「观察时点」"
        : (folded.get(name) ??
          `「${scopes.map((c) => own(c, name)).find((c) => c)?.title ?? name}」`),
    param: (name) => `参数「${defs.get(name)?.title ?? name}」`,
  });
}
const columnsText = (names: string[], v: Voice) => names.map((n) => v.column(n).text).join("、");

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
  if (plan.rls.kind === "scoped") parts.push(viewerScopeText(plan.rls));
  else if (plan.rls.kind === "all") parts.push("查看者拥有全部组织权限");
  if (plan.projected.some((p) => p.pseudonym))
    parts.push("个人标识已在读取边界做会话级不可逆假名化，仅用于关联、去重与计数");
  if (c.type.layer === "entity" && c.type.withheld_pii.length) parts.push("实名字段已按权限移除");
  return parts;
}

function scanStep(g: CheckedGraph, c: CheckedNode, time: TimeBinding): string {
  const src = c.scan!.source;
  const n = voiceFor([c.type.columns], g.param_defs);
  const parts = [`读取「${src.title}」：${renderBinding(time, n)}的记录`];
  if (src.default_predicate) parts.push(`默认纳入规则：${renderExpr(src.default_predicate, n)}`);
  return [...parts, ...governanceText(c)].join("；");
}

function cubeText(groupBy: string[], measures: Record<string, MeasureSpec>, n: Voice) {
  const groups = groupBy.filter((x) => x !== CLOCK_LABEL);
  const head = groups.length ? `按${columnsText(groups, n)}分组汇总` : "整体汇总";
  const body = Object.entries(measures).map(
    ([k, m]) => `「${m.title ?? k}」= ${renderMeasure(m, n)}`,
  );
  return `${head}：${body.join("；")}`;
}

function derivedText(columns: DeriveNode["columns"], n: Voice): string {
  return Object.entries(columns)
    .map(([k, d]) => `「${d.title ?? k}」= ${renderExpr(d.expr, n)}`)
    .join("；");
}

function surveyStep(g: CheckedGraph, c: CheckedNode, node: SurveySummarizeNode): string {
  const src = c.scan!.source;
  const derived = node.answer_derive ?? {};
  const n = voiceFor([derived, src.columns, c.type.columns], g.param_defs);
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
  const n = voiceFor([c.type.columns, src.columns], g.param_defs);
  const extra = node.extra_on?.length ? `，并按${keysText(node.extra_on, n)}对齐` : "";
  const head = `按${n.column(node.entity_col).text}逐人补充全局存续流「${src.title}」（${renderBinding(node.time, n)}的状态${extra}）：存续流不做组织裁剪、不带入任何其他组织属性，仅补充已授权队列的去向`;
  return node.horizon_guard ? [head, horizonStep(c, node.horizon_guard, meta, src.title)] : [head];
}

function selectText(c: CheckedNode, node: SelectNode, n: Voice, final: boolean): string {
  const input = Object.keys(c.input_types[0]?.columns ?? {});
  const covers = input.every((col) => node.columns.some((x) => x.column === col));
  const cols = node.columns.map((col) =>
    col.as && col.as !== col.column
      ? final && covers
        ? `${n.column(col.column).text}→「${col.title ?? col.as}」`
        : `${n.column(col.column).text}（重命名为「${col.title ?? col.as}」）`
      : n.column(col.column).text,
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
  const n = voiceFor(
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
        `${label}按${columnsText(node.partition_by, n)}去重，${node.order_by.length ? `按${orderText(node.order_by, n)}排序后` : ""}保留${node.keep === "first" ? "第一条" : "最后一条"}`,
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
      const fns = Object.entries(node.functions).map(
        ([k, w]) => `「${w.title ?? k}」= ${windowText(node, w, n)}`,
      );
      return [`${label}组内计算（${windowSpec(node, n)}）：${fns.join("；")}`];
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
    case "call":
      return [];
  }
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
      const n = voiceFor([c.input_types[0]!.columns], g.param_defs, folded);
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
