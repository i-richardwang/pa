import {
  boundParams,
  caliberOf,
  metricCalibers,
  type Caliber,
  type FormulaRef,
  type Gate,
  type MetricCaliber,
  type Noun,
  type Params,
  type Scope,
  type Term,
  type TimeWindow,
  type Tracking,
} from "./caliber.ts";
import type { Expr } from "./ir.ts";
import {
  isPeriodEdge,
  periodEdge,
  type PeriodGrain,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import type { CheckedGraph } from "./check_context.ts";
import {
  own,
  type CaliberCard,
  type CaliberFormulaRef,
  type CaliberMetricItem,
  type CaliberStage,
  type ExecutionMeta,
} from "../protocol/types.ts";
import {
  annotated,
  arithmetic,
  atom,
  clause,
  measurePhrase,
  operand,
  phraseOf,
  renderExpr,
  renderTime,
  UNIT_TEXT,
  viewerScopeText,
  windowSpec,
  windowText,
  type Phrase,
  type Voice,
} from "./wording.ts";

export interface NarrateOptions {
  diff_from_certified?: string;
  metric_contexts?: Record<string, string>;

  /** Formulas captured before view filters are pushed through call boundaries. */
  metric_formulas?: CaliberMetricItem[];
}

const PERIOD_TO_DATE_TEXT: Record<PeriodGrain, string> = {
  week: "观察当周",
  month: "观察当月",
  quarter: "季初至今",
  year: "年初至今",
};
const WHOLE_PERIOD_TEXT: Record<PeriodGrain, string> = {
  week: "当周",
  month: "当月",
  quarter: "当季",
  year: "全年",
};
const PERIOD_HINT = { day: "每日", month: "各月", year: "各年" } as const;

/** The period a source is read over, in the reader's calendar terms. */
function bindingText(b: TimeBinding, v: Voice, grain?: string): string {
  const time = (t: TimeExpr) => renderTime(t, v);
  switch (b.mode) {
    case "at":
      if (b.point.kind !== "clock") return `${time(b.point)}当期`;
      return grain === "month" ? "观察月末" : grain === "year" ? "观察年度" : "观察时点";
    case "during": {
      const { from, to } = b;
      const opening =
        isPeriodEdge(from) && periodEdge(from.kind).edge === "start" ? from : undefined;
      const period = opening && periodEdge(opening.kind).grain;
      if (opening && period && opening.of.kind === "clock" && to.kind === "clock")
        return PERIOD_TO_DATE_TEXT[period];
      if (
        from.kind === "shift" &&
        from.amount === -1 &&
        from.unit === "month" &&
        from.of.kind === "start_of_year" &&
        from.of.of.kind === "clock" &&
        to.kind === "clock"
      )
        return "上年年末至观察月末（含期初）";
      if (
        opening &&
        period &&
        isPeriodEdge(to) &&
        to.kind === `end_of_${period}` &&
        JSON.stringify(opening.of) === JSON.stringify(to.of)
      ) {
        if (period === "year" && opening.of.kind === "clock") return "观察当年全年";
        return `${time(opening.of)}${WHOLE_PERIOD_TEXT[period]}`;
      }
      return `${time(from)}至${time(to)}`;
    }
    case "latest_on_or_before":
      if (b.point.kind === "clock") return "截至观察时点最新一期";
      if (b.point.kind === "end_of_year" && b.point.of.kind === "clock")
        return "当年年末（或当年最新一期）";
      return `不晚于${time(b.point)}的最近一期`;
    case "all_history":
      return "全历史";
  }
}

/** A column title without its trailing value legend, as 「是否在职（1=是）」 → 「是否在职」. */
function stripHint(title: string): string {
  return title.replace(/[（(][^）)]*[=＝][^）)]*[）)]\s*$/u, "").trim();
}

function isSimpleExpr(e: Expr, depth = 0): boolean {
  if (depth > 2) return false;
  switch (e.kind) {
    case "lit":
    case "col":
    case "param":
      return true;
    case "binary":
      return (
        ["eq", "neq", "gt", "gte", "lt", "lte", "and", "or"].includes(e.op) &&
        isSimpleExpr(e.left, depth + 1) &&
        isSimpleExpr(e.right, depth + 1)
      );
    case "unary":
      return e.op === "not" && isSimpleExpr(e.arg, depth + 1);
    case "in_set":
      return isSimpleExpr(e.arg, depth + 1) && e.values.length <= 4;
    default:
      return false;
  }
}

const NO_SCOPE: Scope = { titles: {}, formulas: {}, indicators: {}, nouns: {}, periods: {} };

/** The reader register: bound parameter values, resolved formulas and business shorthand. */
function reader(params: Params) {
  function voiceOf(scope: Scope): Voice {
    const title = (name: string) => own(scope.titles, name) ?? name;
    const column = (name: string): Phrase => {
      const formula = own(scope.formulas, name);
      return formula ? phrase(formula) : atom(`「${title(name)}」`);
    };
    const text = (e: Expr) => renderExpr(e, voice);
    const counted = (noun: Noun) => `${noun.label}${noun.person ? "人数" : "数"}`;
    const records = scope.record_noun ? counted(scope.record_noun) : "记录数";

    /** `flag = value` on a yes/no column, read as the state it names. */
    function flagText(name: string, value: string | number | boolean | null) {
      const indicator = own(scope.indicators, name);
      if (indicator && (value === 1 || value === true)) {
        if (isSimpleExpr(indicator.expr)) return text(indicator.expr);
        if (indicator.title) return stripHint(indicator.title);
      }
      if (indicator?.title && (value === 0 || value === false))
        return `非${stripHint(indicator.title)}`;
      const label = stripHint(title(name));
      const member = label.startsWith("是否属于");
      const asked = label.startsWith("是否");
      const stem = member ? label.slice(4) : asked ? label.slice(2) : label;
      const negated = `${member ? "不含" : "非"}${stem}`;
      if (typeof value === "boolean") return value ? stem : negated;
      if (!asked) return undefined;
      if (value === "是" || value === "否") return value === "是" ? stem : negated;
      if (value === 1 || value === 0) return `${value === 1 ? "" : "未"}${label.slice(2)}`;
      return undefined;
    }

    const voice: Voice = {
      column,
      param(name) {
        const bound = own(params, name);
        if (bound?.value == null || Array.isArray(bound.value))
          return `「${bound?.def?.title ?? name}」`;
        return bound.def?.type === "year" ? `${bound.value} 年` : String(bound.value);
      },
      literal: String,
      operators: {
        "+": "+",
        "-": "−",
        "*": "×",
        "/": "÷",
        safe_div: "÷",
        eq: "=",
        neq: "≠",
        gt: ">",
        gte: "≥",
        lt: "<",
        lte: "≤",
        and: "且",
        or: "或",
      },
      edgeLead: (grain) => (grain === "week" ? "当" : ""),
      shorthand(e) {
        if (
          e.kind === "binary" &&
          e.op === "eq" &&
          e.left.kind === "col" &&
          e.right.kind === "lit"
        ) {
          const flag = flagText(e.left.name, e.right.value);
          return flag === undefined ? undefined : atom(flag);
        }
        if (e.kind === "in_set" && e.values.length === 1)
          return atom(`${text(e.arg)} = ${text(e.values[0]!)}`);
        if (e.kind === "coalesce" && e.args.length === 2) {
          const [value, fallback] = e.args as [Expr, Expr];
          return fallback.kind === "lit" && fallback.value === 0
            ? phraseOf(value, voice)
            : undefined;
        }
        if (e.kind !== "case_when" || e.branches.length !== 1) return undefined;
        if (e.else && !(e.else.kind === "lit" && e.else.value === null)) return undefined;
        const { when, result } = e.branches[0]!;
        if (when.kind === "unary" && when.op === "is_not_null")
          return annotated(phraseOf(result, voice), "（无有效基数时为空）");
        if (
          when.kind === "binary" &&
          when.op === "gt" &&
          when.right.kind === "lit" &&
          when.right.value === 0
        ) {
          const guard = when.left.kind === "col" ? title(when.left.name) : "";
          const named = guard && !/^[a-zA-Z0-9_]+$/.test(guard);
          return annotated(phraseOf(result, voice), `（无${named ? guard : "有效数据"}时为空）`);
        }
        return undefined;
      },
      qualifier: (condition) => (/[=≠><≥≤]/.test(condition) ? `${condition} 的` : `${condition}的`),
      count(m, where) {
        if (m.column) return `${where}${operand(column(m.column))}非空计数`;
        return m.where?.kind === "unary" && m.where.op === "is_not_null"
          ? `${text(m.where.arg)}有效${records}`
          : `${where}${records}`;
      },
      distinct(name, where) {
        const noun = own(scope.nouns, name);
        return noun ? `${where}${counted(noun)}` : `${where}${operand(column(name))}去重数`;
      },
      average(name, where) {
        const period = own(scope.periods, name);
        return `${where}${period ? PERIOD_HINT[period] : ""}${operand(column(name))}均值`;
      },
      ratio: (numerator, denominator) => arithmetic("safe_div", numerator, denominator, "÷"),
    };
    return voice;
  }

  function phrase(term: Term): Phrase {
    switch (term.kind) {
      case "column":
      case "metric":
        return atom(`「${term.title}」`);
      case "expr":
        return phraseOf(term.expr, voiceOf(term.scope));
      case "measure":
        return measurePhrase(term.measure, voiceOf(term.scope));
      case "window": {
        const v = voiceOf(term.scope);
        return clause(`${windowSpec(term.node, v)}，${windowText(term.node, term.fn, v)}`);
      }
      case "overall": {
        const inner = phrase(term.term);
        return inner.text.includes("（整体）") ? inner : annotated(inner, "（整体）");
      }
      case "source_column":
        return atom(`「${term.source}」的「${term.column}」`);
      case "either":
        return clause([...new Set(term.terms.map((t) => phrase(t).text))].join(" 或 "));
    }
  }

  const plain = voiceOf(NO_SCOPE);
  const span = (w: TimeWindow) => bindingText(w.binding, plain, w.grain);

  function reads({ windows, org_context }: Pick<MetricCaliber, "windows" | "org_context">) {
    const spans = new Map<string, Set<string>>();
    for (const w of windows ?? [])
      spans.set(w.source, (spans.get(w.source) ?? new Set()).add(span(w)));
    return {
      ...(spans.size && {
        source: [...spans.keys()].join("、"),
        time_window: [...spans]
          .map(([source, texts]) => (spans.size > 1 ? `${source}：` : "") + [...texts].join("、"))
          .join("；"),
      }),
      ...(org_context && { org_context }),
    };
  }

  function ref(r: FormulaRef): CaliberFormulaRef {
    const { unit_id, version, status, title } = r;
    return {
      unit_id,
      version,
      status,
      title,
      summary: phrase(r.formula).text,
      ...reads(r),
      ...(r.children.length && { children: r.children.map(ref) }),
    };
  }

  function metric(m: MetricCaliber): CaliberMetricItem {
    return {
      key: m.key,
      title: m.title,
      formula: phrase(m.term).text,
      ...reads(m),
      refs: m.refs.map(ref),
    };
  }

  function tracking(t: Tracking): string {
    switch (t.kind) {
      case "dedupe": {
        const v = voiceOf(t.scope);
        const keys = t.columns.map((name) => v.column(name).text).join("、");
        return `按${keys}去重锁定${t.entity ? "分析队列" : "对象"}`;
      }
      case "survival":
        return `关联「${t.source}」核验对象存续状态`;
      case "horizon": {
        const period = `${t.amount} ${UNIT_TEXT[t.unit]}`;
        return `设 ${period}观测期保护，自动排除未满 ${period}的未成熟样本`;
      }
      case "window": {
        const v = voiceOf(t.scope);
        const fns = Object.values(t.node.functions).map((w) => windowText(t.node, w, v));
        return `${windowSpec(t.node, v)}，${t.node.label ?? `分组计算${fns.join("、")}`}`;
      }
    }
  }

  return { voiceOf, span, metric, tracking };
}

function gateText(gate: Gate): string {
  switch (gate.kind) {
    case "viewer_scope":
      return viewerScopeText(gate.rls);
    case "anonymous":
      return gate.k > 0
        ? `强匿名保护：仅按安全维度汇总，少于 ${gate.k} 份答卷的结果隐藏，不关联个人身份`
        : "强匿名保护：仅按安全维度汇总，不关联个人身份";
    case "min_support":
      return `非公开维度下，少于 ${gate.k} 个样本的分组整行不展示`;
    case "suppressed":
      return `小样本保护：已隐藏 ${gate.cells} 个单元格（k = ${gate.thresholds.join("、")}）`;
    case "censored": {
      const tail = gate.suppressed ? "（数量因小样本保护隐藏）" : ` ${gate.count} 条`;
      return `${gate.clock_label} 右删失保护：已排除观测未满 ${gate.amount} ${UNIT_TEXT[gate.unit]} 的样本${tail}`;
    }
  }
}

const FILTER_STAGE = { population: "人群前置筛选", result: "结果后置切片" } as const;

export function caliberMetrics(g: CheckedGraph): CaliberMetricItem[] {
  return metricCalibers(g).map(reader(boundParams(g)).metric);
}

export function caliberCard(
  g: CheckedGraph,
  meta: ExecutionMeta | undefined,
  options: NarrateOptions,
): CaliberCard {
  const caliber: Caliber = caliberOf(g, meta);
  const read = reader(boundParams(g));
  const unique = (texts: string[]) => [...new Set(texts)];
  const tracking = unique(caliber.tracking.map(read.tracking));
  const contexts = options.metric_contexts ?? {};
  const formulas = options.metric_formulas ?? caliberMetrics(g);
  const out = g.output.type;
  const orgs = new Set(Object.values(contexts));
  for (const m of formulas) if (m.org_context) orgs.add(m.org_context);
  if (!orgs.size && out.org_context) orgs.add(out.org_context);
  const metrics = formulas.map((m) => {
    const org = own(contexts, m.key) ?? m.org_context;
    const { org_context: _shared, ...rest } = m;
    return orgs.size > 1 && org ? { ...rest, org_context: org } : rest;
  });
  const labels = g.clock.points.map((p) => p.label);
  const time =
    labels.length === 1 ? labels[0] : `${labels[0]} 至 ${labels.at(-1)}（${labels.length} 期）`;
  const groups = g.output_columns.filter((c) => c.role === "dimension").map((c) => c.title);
  const sources = caliber.anchors.length
    ? unique(caliber.anchors.map((w) => `「${w.source}」（${read.span(w)}）`))
    : unique(caliber.sources.map((s) => `「${s}」`));
  const stages: CaliberStage[] = [
    { stage: "圈定对象", detail: `从${sources.join("、")}圈定统计对象` },
    ...(tracking.length ? [{ stage: "追踪观测", detail: tracking.join("；") }] : []),
    {
      stage: "汇总计算",
      detail: `${groups.length ? `按${groups.join("、")}分组` : "全量"}计算${metrics.length ? metrics.map((m) => `「${m.title}」`).join("、") : "结果"}`,
    },
  ];
  const diff = options.diff_from_certified ?? g.unit.lineage?.patch_summary?.join("，");
  return {
    ...(g.unit.status === "derived" && diff && { diff_highlight: diff }),
    metrics,
    ...((tracking.length || g.unit.status === "draft") && { exploration_stages: stages }),
    scope: unique(caliber.scope.map((c) => renderExpr(c.expr, read.voiceOf(c.scope)))),
    filters: unique(
      caliber.filters.map(
        (f) => `${FILTER_STAGE[f.stage]}：${renderExpr(f.expr, read.voiceOf(f.scope))}`,
      ),
    ),
    time_and_org: [
      `观察时点 ${time}`,
      ...(orgs.size ? [`组织归属按${[...orgs].join("、")}`] : []),
    ].join(" · "),
    notices: unique(caliber.gates.map(gateText)),
    watermarks: Object.entries(meta?.effective_watermarks ?? g.effective_watermarks).map(
      ([id, through]) => ({ source: own(g.catalog.sources, id)?.title ?? id, through }),
    ),
  };
}
