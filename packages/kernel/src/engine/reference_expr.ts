import { pointToDate, pointToStartDate } from "../protocol/clock.ts";
import type { ParamDef, TimeUnit, CalendarGrain } from "../protocol/schema_primitives.ts";
import { own, type ScalarType } from "../protocol/types.ts";
import { CLOCK_LABEL, CLOCK_POINT } from "./expr_check.ts";
import { exprScalar, orderDomain, type Expr, type MeasureSpec } from "./ir.ts";
import { rank, unrank, type Declared } from "./sql_semantics.ts";
import {
  isPeriodEdge,
  namesDay,
  paramValueToDate,
  periodEdge,
  type ClockPoint,
  type TimeExpr,
} from "./temporal.ts";

export const literal = (value: unknown): string => {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number" && Number.isFinite(value))
    return Number.isInteger(value) ? String(value) : `CAST(${value} AS DOUBLE)`;
  if (typeof value !== "string") throw new TypeError("Invalid SQL literal");
  if (value.includes("\0")) return `(${value.split("\0").map(literal).join(" || CHR(0) || ")})`;
  return `'${value.replaceAll("'", "''")}'`;
};
export const date = (day: string) => `DATE ${literal(day)}`;
const asDate = (sql: string) => `CAST(${sql} AS DATE)`;
export const shift = (sql: string, amount: number, unit: TimeUnit) =>
  asDate(`${sql} ${amount < 0 ? "-" : "+"} INTERVAL '${Math.abs(amount)}' ${unit.toUpperCase()}`);

type Edge = "start" | "end";
export interface Scope {
  col(name: string): string;
  scalar(name: string): ScalarType | undefined;
  ordered: Declared;
}

const OR = 1,
  AND = 2,
  NOT = 3,
  CMP = 4,
  SUM = 5,
  PRODUCT = 6,
  ATOM = 7;
type SqlType = "date" | "timestamp" | "double" | "other";
type Value = { text: string; prec: number; sqlType: SqlType };
const value = (text: string, prec = ATOM, sqlType: SqlType = "other"): Value => ({
  text,
  prec,
  sqlType,
});
const wrap = (v: Value, minPrec: number) => (v.prec < minPrec ? `(${v.text})` : v.text);
const temporal = (type: string) => (type === "date" || type === "timestamp" ? type : "other");
function cast(v: Value, type: SqlType) {
  return type === "other" || v.sqlType === type
    ? v
    : value(`CAST(${v.text} AS ${type.toUpperCase()})`, ATOM, type);
}

export function and(parts: (Value | string)[], indent?: string) {
  return parts
    .map((p) => (typeof p === "string" ? p : wrap(p, parts.length > 1 ? AND : OR)))
    .join(indent === undefined ? " AND " : `\n${indent}AND `);
}

const long = (s: string) => s.length > 84 || s.includes("\n");
export function caseWhen(test: string, yes: string, no: string | undefined, pad: string) {
  const other = no === undefined ? "" : ` ELSE ${no}`;
  const inline = `CASE WHEN ${test} THEN ${yes}${other} END`;
  return long(inline)
    ? `CASE\n${pad}  WHEN ${test}\n${pad}  THEN ${yes}${other && `\n${pad} ${other}`}\n${pad}END`
    : inline;
}

function divide(a: Value, b: Value, pad: string) {
  const num = wrap(cast(a, "double"), PRODUCT);
  const den = `NULLIF(${b.text}, 0)`;
  const sep = long(num + den) ? `\n${pad}  ` : " ";
  return value(`${num}${sep}/ ${den}`, PRODUCT, "double");
}

export function extreme(fn: "min" | "max", col: string, domain?: string[], over = "") {
  const agg = (value: string) => `${fn.toUpperCase()}(${value})${over}`;
  return domain ? unrank(agg(rank(col, domain, literal)), domain, literal) : agg(col);
}

/** Count anniversaries in chronological order, clipping them to the shorter month's last day. */
function elapsed(unit: TimeUnit, a: string, b: string) {
  if (unit === "day") return value(`DATEDIFF('day', ${a}, ${b})`);
  const early = `LEAST(${a}, ${b})`;
  const late = `GREATEST(${a}, ${b})`;
  const short = `EXTRACT(DAY FROM ${late}) < EXTRACT(DAY FROM ${early}) AND EXTRACT(DAY FROM ${late} + INTERVAL '1' DAY) <> 1`;
  const months = `ABS(DATEDIFF('month', ${a}, ${b})) - CASE WHEN ${short} THEN 1 ELSE 0 END`;
  return value(
    `CASE WHEN ${a} > ${b} THEN -1 ELSE 1 END * ${unit === "year" ? `CAST(FLOOR((${months}) / 12) AS BIGINT)` : `(${months})`}`,
    PRODUCT,
  );
}

const operators = {
  "+": ["+", SUM],
  "-": ["-", SUM],
  "*": ["*", PRODUCT],
  "/": ["/", PRODUCT],
  and: ["AND", AND],
  or: ["OR", OR],
  eq: ["=", CMP],
  neq: ["<>", CMP],
  gt: [">", CMP],
  gte: [">=", CMP],
  lt: ["<", CMP],
  lte: ["<=", CMP],
} as const;

/** A week can cross a month or a year boundary. */
function aligned(t: TimeExpr, grain: CalendarGrain): boolean {
  if (t.kind === "shift" && grain === "month" && t.unit !== "day") return aligned(t.of, grain);
  if (!isPeriodEdge(t)) return false;
  const start = periodEdge(t.kind);
  return (
    start.edge === "start" &&
    (start.grain === grain || (grain === "month" && start.grain !== "week"))
  );
}

export class ReferenceExpr {
  readonly defs: Map<string, ParamDef>;
  readonly missing = new Set<string>();
  usedClock = false;
  constructor(
    private readonly point: ClockPoint,
    defs: ParamDef[],
    readonly params: Record<string, unknown>,
  ) {
    this.defs = new Map(defs.map((d) => [d.name, d]));
  }

  private param(name: string, edge?: Edge) {
    const type = this.defs.get(name)!.type;
    const bound = own(this.params, name);
    const isDate = type === "date" || type === "month" || (type === "year" && edge);
    if (bound !== undefined)
      return isDate ? date(paramValueToDate(type, bound, edge)) : literal(bound);
    this.missing.add(name);
    const token = `:${name}`;
    if (!isDate) return token;
    if (type === "date") return asDate(token);
    const start = asDate(`CAST(${token} AS VARCHAR) || '${type === "year" ? "-01-01" : "-01"}'`);
    return edge === "start"
      ? start
      : asDate(`${start} + INTERVAL '1' ${type.toUpperCase()} - INTERVAL '1' DAY`);
  }

  get observation() {
    this.usedClock = true;
    return this.point;
  }

  clock(name: string) {
    if (name !== CLOCK_POINT && name !== CLOCK_LABEL) return;
    return name === CLOCK_POINT ? date(this.observation.date) : literal(this.observation.label);
  }

  edge(t: TimeExpr, s: Scope, side: Edge, grain: CalendarGrain | "wave") {
    const day = this.time(t, s, side, grain === "wave");
    return grain === "wave" || grain === "day" || aligned(t, grain)
      ? value(day, ATOM, "date")
      : value(`DATE_TRUNC('${grain}', ${day})`, ATOM, "timestamp");
  }

  private time(t: TimeExpr, s: Scope, edge: Edge = "end", wave = false): string {
    if (isPeriodEdge(t)) {
      const { edge: side, grain } = periodEdge(t.kind);
      const start = this.edge(t.of, s, "end", grain);
      return side === "start"
        ? cast(start, "date").text
        : asDate(`${start.text} + INTERVAL '1' ${grain.toUpperCase()} - INTERVAL '1' DAY`);
    }
    switch (t.kind) {
      case "clock":
        return date(
          wave && edge === "start"
            ? pointToStartDate(this.observation.label)
            : this.observation.date,
        );
      case "literal_date":
        return date(t.value);
      case "literal_month":
      case "literal_year":
        return date(edge === "start" ? pointToStartDate(t.value) : pointToDate(t.value));
      case "event_col":
        return cast(this.column(t.column, s), "date").text;
      case "param_ref":
        return this.param(t.param, edge);
      case "shift_event":
      case "shift": {
        const inner = this.time(t.of, s, edge, wave);
        const day = namesDay(t.of, (p) => this.defs.get(p)?.type === "date");
        const period =
          day === "clock" ? pointToStartDate(this.point.label) !== this.point.date : !day;
        if (wave && edge === "end" && period)
          return shift(shift(shift(inner, 1, "day"), t.amount, t.unit), -1, "day");
        return shift(inner, t.amount, t.unit);
      }
    }
  }

  // A logical timestamp column may physically be TIMESTAMPTZ. Its cast cannot be elided.
  private column(name: string, s: Scope) {
    return value(
      s.col(name),
      ATOM,
      name === CLOCK_POINT || s.scalar(name) === "date" ? "date" : "other",
    );
  }

  expr(e: Expr, s: Scope, pad = ""): Value {
    const sub = (x: Expr) => this.expr(x, s, pad);
    const scalar = (x: Expr) =>
      x.kind === "col" && x.name === CLOCK_POINT ? "date" : exprScalar(x, s.scalar, this.defs);
    switch (e.kind) {
      case "lit": {
        const type = temporal(scalar(e));
        if (type !== "other") return value(`${type.toUpperCase()} ${literal(e.value)}`, ATOM, type);
        return value(
          literal(e.value),
          ATOM,
          typeof e.value === "number" && !Number.isInteger(e.value) ? "double" : "other",
        );
      }
      case "col":
        return this.column(e.name, s);
      case "param":
        return value(this.param(e.name), ATOM, temporal(scalar(e)));
      case "binary": {
        if (e.op === "safe_div") return divide(sub(e.left), sub(e.right), pad);
        const [op, prec] = operators[e.op];
        const domain = orderDomain(e, s.ordered);
        const types = prec === CMP ? [scalar(e.left), scalar(e.right)] : [];
        const type = types.includes("timestamp")
          ? "timestamp"
          : types.includes("date")
            ? "date"
            : "other";
        const side = (v: Value) => (domain ? value(rank(v.text, domain, literal)) : cast(v, type));
        const left = side(sub(e.left)),
          right = side(sub(e.right));
        const a = wrap(left, prec === CMP ? prec + 1 : prec);
        const b = wrap(right, prec >= CMP ? prec + 1 : prec);
        const sep = prec <= AND && long(a + b) ? `\n${pad}  ` : " ";
        return value(`${a}${sep}${op} ${b}`, prec, e.op === "/" ? "double" : "other");
      }
      case "unary": {
        const arg = sub(e.arg);
        return e.op === "not"
          ? value(`NOT ${wrap(arg, NOT)}`, NOT)
          : value(`${wrap(arg, CMP + 1)} IS ${e.op === "is_null" ? "" : "NOT "}NULL`, CMP);
      }
      case "in_set": {
        const values = e.values.flatMap((x) => {
          const v = x.kind === "param" ? own(this.params, x.name) : undefined;
          return Array.isArray(v) ? v.map(literal) : [sub(x).text];
        });
        return value(`${wrap(sub(e.arg), CMP + 1)} IN (${values.join(", ")})`, CMP);
      }
      case "contains":
        return value(
          `POSITION(CAST(${sub(e.value).text} AS VARCHAR) IN CAST(${sub(e.arg).text} AS VARCHAR)) > 0`,
          CMP,
        );
      case "case_when": {
        const type = temporal(scalar(e));
        const parts = e.branches.map(
          (br) =>
            `WHEN ${this.expr(br.when, s, `${pad}     `).text} THEN ${cast(sub(br.result), type).text}`,
        );
        if (e.else) parts.push(`ELSE ${cast(sub(e.else), type).text}`);
        const flat = `CASE ${parts.join(" ")} END`;
        return value(
          long(flat) ? `CASE\n${pad}  ${parts.join(`\n${pad}  `)}\n${pad}END` : flat,
          ATOM,
          type,
        );
      }
      case "coalesce": {
        const type = temporal(scalar(e));
        return value(
          `COALESCE(${e.args.map((x) => cast(sub(x), type).text).join(", ")})`,
          ATOM,
          type,
        );
      }
      case "date_diff":
        return elapsed(e.unit, cast(sub(e.from), "date").text, cast(sub(e.to), "date").text);
      case "date_trunc": {
        const day = cast(sub(e.arg), "date");
        return e.unit === "day" || (e.arg.kind === "time_eval" && aligned(e.arg.time, e.unit))
          ? day
          : value(asDate(`DATE_TRUNC('${e.unit}', ${day.text})`), ATOM, "date");
      }
      case "extract":
        return value(`EXTRACT(${e.part.toUpperCase()} FROM ${cast(sub(e.arg), "date").text})`);
      case "time_eval":
        return value(this.time(e.time, s), ATOM, "date");
    }
  }

  measure(m: MeasureSpec, s: Scope, pad: string): Value {
    if (m.op === "safe_ratio")
      return divide(this.measure(m.numerator, s, pad), this.measure(m.denominator, s, pad), pad);
    const arg = (name?: string) => {
      const col = name ? s.col(name) : "*";
      return m.where
        ? caseWhen(this.expr(m.where, s, pad).text, name ? col : "1", undefined, pad)
        : col;
    };
    const col = arg(m.column);
    switch (m.op) {
      case "count_distinct":
        return value(`COUNT(DISTINCT ${col})`);
      case "count":
      case "sum":
      case "avg":
        return value(`${m.op.toUpperCase()}(${col})`);
      case "min":
      case "max":
        return value(extreme(m.op, col, s.ordered(m.column)));
      case "corr":
        return value(`CORR(${col}, ${arg(m.column_b)})`);
      case "quantile":
        return value(`PERCENTILE_CONT(${m.quantile}) WITHIN GROUP (ORDER BY ${col})`);
    }
  }
}
