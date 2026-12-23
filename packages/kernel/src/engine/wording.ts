import type { RlsPlan } from "./check_context.ts";
import type {
  BinaryOp,
  Expr,
  JoinKeyPair,
  JoinNode,
  LeafMeasure,
  MeasureSpec,
  WindowExpr,
  WindowNode,
} from "./ir.ts";
import type { OrderSpec } from "../protocol/schema_primitives.ts";
import {
  isPeriodEdge,
  periodEdge,
  type PeriodGrain,
  type TimeBinding,
  type TimeExpr,
} from "./temporal.ts";
import type { TimeUnit } from "../protocol/schema_primitives.ts";
import { own, type TimeGrain } from "../protocol/types.ts";

export const UNIT_TEXT: Record<TimeUnit, string> = { day: "天", month: "个月", year: "年" };

const SUM = 0;
const PRODUCT = 1;
const ATOM = 2;

/** Rendered text and how tightly it binds, so a formula placed inside another keeps its meaning. */
export interface Phrase {
  text: string;
  level: typeof SUM | typeof PRODUCT | typeof ATOM;
}
export const atom = (text: string): Phrase => ({ text, level: ATOM });
/** A phrase with internal punctuation: arithmetic around it needs parentheses. */
export const clause = (text: string): Phrase => ({ text, level: SUM });

/** `p` carrying a trailing note; only an atom still reads as one unit afterwards. */
export const annotated = (p: Phrase, note: string): Phrase => ({
  text: `${p.text}${note}`,
  level: p.level === ATOM ? ATOM : SUM,
});
/** `p` where a suffix or prefix attaches to it as a whole. */
export const operand = (p: Phrase): string => (p.level === ATOM ? p.text : `（${p.text}）`);

/** Sets words in a row, spaced unless one is Chinese and the other bears its own quotes. */
function inRow(...words: string[]): string {
  return words.reduce((text, word) => {
    const quoted = /[」”）}]$/u.test(text) && /^\p{Script=Han}/u.test(word);
    const quotes = /\p{Script=Han}$/u.test(text) && /^[「“（{]/u.test(word);
    return quoted || quotes ? `${text}${word}` : `${text} ${word}`;
  });
}

const ARITHMETIC: Partial<Record<BinaryOp, Phrase["level"]>> = {
  "+": SUM,
  "-": SUM,
  "*": PRODUCT,
  "/": PRODUCT,
  safe_div: PRODUCT,
};

/** Joins two operands, parenthesizing whichever would otherwise regroup under `op`. */
export function arithmetic(op: BinaryOp, left: Phrase, right: Phrase, sign: string): Phrase {
  const level = ARITHMETIC[op]!;
  const regroups = op !== "+" && op !== "*";
  const side = (p: Phrase, tail: boolean) =>
    p.level < level || (tail && regroups && p.level === level) ? `（${p.text}）` : p.text;
  return { text: `${side(left, false)} ${sign} ${side(right, true)}`, level };
}

/**
 * How one register words the IR. The expert register narrates steps and diffs literally; the
 * reader register of the caliber card resolves names and prefers business shorthand.
 */
export interface Voice {
  column(name: string): Phrase;
  param(name: string): string;
  literal(value: string | number | boolean): string;
  operators: Record<BinaryOp, string>;
  /** The words before the edge of the period around `time`, as 「观察时点所在」 in 「观察时点所在月初」. */
  edgeLead(grain: PeriodGrain, time: string, observed: boolean): string;
  /** A wording this register prefers over the literal reading of `e`. */
  shorthand?(e: Expr): Phrase | undefined;
  /** Turns a rendered condition into the qualifier in front of an aggregate. */
  qualifier(condition: string): string;
  count(m: Extract<LeafMeasure, { op: "count" }>, where: string): string;
  distinct(column: string, where: string): string;
  average(column: string, where: string): string;
  ratio(numerator: Phrase, denominator: Phrase): Phrase;
}

interface Names {
  column: (name: string) => string;
  param: (name: string) => string;
}
const RAW_NAMES: Names = {
  column: (name) => `「${name}」`,
  param: (name) => `参数「${name}」`,
};

export function expertVoice(names: Names = RAW_NAMES): Voice {
  const column = (name: string) => names.column(name);
  return {
    column: (name) => atom(column(name)),
    param: names.param,
    literal: (value) => (typeof value === "string" ? `“${value}”` : String(value)),
    operators: {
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
    },
    edgeLead: (_grain, time) => `${time}所在`,
    qualifier: (condition) => inRow("满足", condition, "的"),
    count: (m, where) => (m.column ? `${where}${column(m.column)}非空计数` : `${where}记录数`),
    distinct: (name, where) => `${where}${column(name)}去重计数`,
    average: (name, where) => `${where}${column(name)}平均值`,
    ratio: (numerator, denominator) =>
      atom(`${numerator.text} ÷ ${denominator.text}（分母为 0 时记为空）`),
  };
}
const EXPERT = expertVoice();

/** Names of a period's edges, of its record at the clock, of its days up to the clock, and of it all. */
const PERIOD_TEXT: Record<
  PeriodGrain,
  { start: string; end: string; observed: string; to_date: string; whole: string }
> = {
  week: {
    start: "周周一",
    end: "周周日",
    observed: "观察当周",
    to_date: "观察当周",
    whole: "当周",
  },
  month: {
    start: "月初",
    end: "月末",
    observed: "观察月末",
    to_date: "观察当月",
    whole: "当月",
  },
  quarter: {
    start: "季初",
    end: "季末",
    observed: "观察季度",
    to_date: "季初至今",
    whole: "当季",
  },
  year: {
    start: "年初",
    end: "年末",
    observed: "观察年度",
    to_date: "年初至今",
    whole: "全年",
  },
};

function shiftText(base: string, amount: number, unit: TimeUnit): string {
  if (amount === 0) return base;
  return `${base}${amount < 0 ? "前" : "后"} ${Math.abs(amount)} ${UNIT_TEXT[unit]}`;
}

export function renderTime(t: TimeExpr, v: Voice = EXPERT): string {
  if (isPeriodEdge(t)) {
    const { edge, grain } = periodEdge(t.kind);
    return `${v.edgeLead(grain, renderTime(t.of, v), t.of.kind === "clock")}${PERIOD_TEXT[grain][edge]}`;
  }
  switch (t.kind) {
    case "clock":
      return "观察时点";
    case "shift":
    case "shift_event":
      return shiftText(renderTime(t.of, v), t.amount, t.unit);
    case "event_col":
      return v.column(t.column).text;
    case "literal_date":
    case "literal_month":
      return t.value;
    case "literal_year":
      return `${t.value} 年`;
    case "param_ref":
      return v.param(t.param);
  }
}

/** Where a span begins: counted back from the start of the year, a month goes by its own name. */
function renderFrom(t: TimeExpr, v: Voice): string {
  if (
    t.kind === "shift" &&
    t.unit === "month" &&
    t.of.kind === "start_of_year" &&
    t.of.of.kind === "clock" &&
    t.amount < 0 &&
    t.amount >= -12
  )
    return `上年 ${13 + t.amount} 月`;
  return renderTime(t, v);
}

/** The span a binding reads of a source whose own period is `grain`. */
export function renderBinding(b: TimeBinding, v: Voice = EXPERT, grain?: TimeGrain): string {
  const time = (t: TimeExpr) => renderTime(t, v);
  switch (b.mode) {
    case "at": {
      const period = b.point.kind === "clock" && grain && own(PERIOD_TEXT, grain);
      return period ? period.observed : `${time(b.point)}当期`;
    }
    case "during": {
      const { from, to } = b;
      if (isPeriodEdge(from) && periodEdge(from.kind).edge === "start") {
        const period = periodEdge(from.kind).grain;
        if (from.of.kind === "clock" && to.kind === "clock") return PERIOD_TEXT[period].to_date;
        const closes = isPeriodEdge(to) && to.kind === `end_of_${period}`;
        if (closes && JSON.stringify(from.of) === JSON.stringify(to.of))
          return `${time(from.of)}${PERIOD_TEXT[period].whole}`;
      }
      return `${renderFrom(from, v)}至${time(to)}`;
    }
    case "latest_on_or_before":
      return `截至${time(b.point)}最新一期`;
    case "all_history":
      return "全历史";
  }
}

export function phraseOf(e: Expr, v: Voice): Phrase {
  const short = v.shorthand?.(e);
  if (short) return short;
  const r = (x: Expr) => phraseOf(x, v).text;
  switch (e.kind) {
    case "lit":
      return atom(e.value === null ? "空值" : v.literal(e.value));
    case "col":
      return v.column(e.name);
    case "param":
      return atom(v.param(e.name));
    case "binary": {
      const sign = v.operators[e.op];
      if (ARITHMETIC[e.op] !== undefined)
        return arithmetic(e.op, phraseOf(e.left, v), phraseOf(e.right, v), sign);
      const body = inRow(r(e.left), sign, r(e.right));
      return atom(e.op === "or" ? `（${body}）` : body);
    }
    case "unary":
      if (e.op === "not") return atom(`非（${r(e.arg)}）`);
      return atom(`${r(e.arg)}${e.op === "is_null" ? "为空" : "不为空"}`);
    case "in_set":
      return atom(`${r(e.arg)}属于{${e.values.map(r).join("、")}}`);
    case "contains":
      return atom(inRow(`${r(e.arg)}包含`, r(e.value)));
    case "case_when":
      return atom(
        `按条件取值（${e.branches.map((b) => inRow("当", r(b.when), "时取", r(b.result))).join("；")}${e.else ? `；${inRow("否则取", r(e.else))}` : ""}）`,
      );
    case "coalesce":
      return atom(`依次取首个非空值（${e.args.map(r).join("、")}）`);
    case "date_diff":
      return atom(`${r(e.from)}至${r(e.to)}的${UNIT_TEXT[e.unit]}数`);
    case "date_trunc":
      return atom(
        `${r(e.arg)}所在${{ day: "日", week: "周", month: "月", quarter: "季度", year: "年" }[e.unit]}`,
      );
    case "extract":
      return atom(`${r(e.arg)}的${e.part === "year" ? "年份" : "月份"}`);
    case "time_eval":
      return atom(renderTime(e.time, v));
  }
}

export const renderExpr = (e: Expr, v: Voice = EXPERT): string => phraseOf(e, v).text;

export function measurePhrase(m: MeasureSpec, v: Voice): Phrase {
  if (m.op === "safe_ratio")
    return v.ratio(measurePhrase(m.numerator, v), measurePhrase(m.denominator, v));
  const where = m.where ? v.qualifier(renderExpr(m.where, v)) : "";
  const col = (name: string) => operand(v.column(name));
  switch (m.op) {
    case "count":
      return atom(v.count(m, where));
    case "count_distinct":
      return atom(v.distinct(m.column, where));
    case "avg":
      return atom(v.average(m.column, where));
    case "sum":
      return atom(`${where}${col(m.column)}合计`);
    case "min":
      return atom(`${where}${col(m.column)}最小值`);
    case "max":
      return atom(`${where}${col(m.column)}最大值`);
    case "quantile":
      return atom(
        m.quantile === 0.5
          ? `${where}${col(m.column)}中位数`
          : `${where}${col(m.column)}的 P${Math.round(m.quantile * 100)} 分位数`,
      );
    case "corr":
      return atom(`${where}${col(m.column)}与${col(m.column_b)}的相关系数`);
  }
}

export const renderMeasure = (m: MeasureSpec, v: Voice = EXPERT): string =>
  measurePhrase(m, v).text;

export const orderText = (o: OrderSpec[], v: Voice) =>
  o.map((x) => `${v.column(x.column).text}${x.direction === "asc" ? "升序" : "降序"}`).join("、");

export function windowSpec(node: WindowNode, v: Voice) {
  const partition = node.partition_by.length
    ? `按${node.partition_by.map((name) => v.column(name).text).join("、")}分组`
    : "全体记录";
  return node.order_by.length ? `${partition}，按${orderText(node.order_by, v)}排序` : partition;
}

/** Plain-language window function; ordered aggregates default to a running frame in SQL. */
export function windowText(node: WindowNode, w: WindowExpr, v: Voice): string {
  const col = w.column ? v.column(w.column).text : "";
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

const JOIN_TEXT = {
  inner: "内关联",
  full: "全外关联",
  left: "左关联",
  semi: "仅保留在",
  anti: "剔除在",
} as const;

export const keysText = (keys: JoinKeyPair[], v: Voice) =>
  keys
    .map((p) => {
      const left = v.column(p.left).text;
      return p.left === p.right ? left : `${left}=${v.column(p.right).text}`;
    })
    .join("、");

export function renderJoinHead(node: JoinNode, rightTitle: string, v: Voice): string {
  const keys = node.on.length ? `按${keysText(node.on, v)}匹配` : "按观察时点对齐";
  if (node.join_type === "semi" || node.join_type === "anti")
    return `${JOIN_TEXT[node.join_type]}「${rightTitle}」中存在的记录（${keys}）`;
  return `${JOIN_TEXT[node.join_type]}「${rightTitle}」（${keys}）`;
}

/** Org scope a viewer's grants narrow a source read to. */
export function viewerScopeText(rls: Extract<RlsPlan, { kind: "scoped" }>): string {
  const layers = rls.clauses.map((clause) => [
    ...clause.orgs.map((o) => `组织「${o}」`),
    ...clause.dept_ids.map((id) => `部门 ${id} 及其下级`),
  ]);
  return `按查看者权限限定为${
    layers.every((grants) => grants.length)
      ? layers.map((grants) => grants.join("、")).join("，且属于")
      : "（无授权范围，结果为空）"
  }`;
}
