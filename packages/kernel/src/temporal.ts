import {
  ISO_DATE_RE as DATE_RE,
  isValidIsoDate,
  ISO_YEAR_RE as year,
  ISO_MONTH_RE as MONTH_RE,
  TimeUnitSchema as unit,
  type CalendarGrain,
  type TimeUnit,
} from "./schema_primitives.ts";
export type { TimeUnit } from "./schema_primitives.ts";
import { z } from "zod";
import { type TimeGrain, diagnostic, KernelError, own } from "./types.ts";

/** A date is its own day period, so only coarser grains have distinct edges. */
export type PeriodGrain = Exclude<CalendarGrain, "day">;
export type PeriodEdgeKind = `${"start" | "end"}_of_${PeriodGrain}`;
export type PeriodEdgeExpr = { kind: PeriodEdgeKind; of: TimeExpr };
export type ClockTimeExpr =
  | { kind: "clock" }
  | PeriodEdgeExpr
  | { kind: "shift"; of: TimeExpr; amount: number; unit: TimeUnit };
export type EventTimeExpr =
  | { kind: "event_col"; column: string }
  | { kind: "shift_event"; of: EventTimeExpr; amount: number; unit: TimeUnit };
export type AbsoluteTimeExpr =
  | { kind: "literal_date"; value: string }
  | { kind: "literal_month"; value: string }
  | { kind: "literal_year"; value: number }
  | { kind: "param_ref"; param: string };
export type TimeExpr = ClockTimeExpr | EventTimeExpr | AbsoluteTimeExpr;

export type TimeBinding =
  | { mode: "at"; point: TimeExpr }
  | { mode: "during"; from: TimeExpr; to: TimeExpr }
  | { mode: "latest_on_or_before"; point: TimeExpr }
  | { mode: "all_history" };

export type ClockSpec =
  | { kind: "point"; at: string }
  | { kind: "latest" }
  | { kind: "series"; points: string[] }
  | { kind: "range"; from: string; to: string; grain: "week" | "month" | "quarter" | "year" };

export type ClockShorthandInput = string | string[] | ClockSpec;
type TrailingClock = { kind: "trailing"; count: number; unit: "month" | "year" };
export type ParsedClockShorthand = { kind: "clock"; clock: ClockSpec } | TrailingClock;

export interface HorizonGuard {
  anchor_col: string;
  amount: number;
  unit: TimeUnit;
  policy: "exclude_immature" | "flag_immature";
  flag_column?: string;
}

export interface ClockPoint {
  /** Observation date `τ` (`YYYY-MM-DD`); month and year points resolve to the period end. */
  date: string;
  label: string;
}

export interface SavedArtifactSpec {
  id: string;
  title: string;
  /** `logic_digest`: `logicDigest` of the pinned unit's closure when the artifact was saved. */
  logic_pin:
    | { mode: "follow"; unit_id: string }
    | { mode: "pinned"; unit_id: string; version: string; logic_digest?: string };
  vintage_pin: { mode: "latest" } | { mode: "pinned"; vintage: string };
  clock_pin:
    | {
        mode: "relative";
        spec: { kind: "latest" } | TrailingClock;
      }
    | { mode: "fixed"; spec: ClockSpec };
  params: Record<string, unknown>;
}

const PERIOD_EDGES = Object.fromEntries(
  (["week", "month", "quarter", "year"] as const).flatMap((grain) =>
    (["start", "end"] as const).map((edge) => [`${edge}_of_${grain}`, { edge, grain }]),
  ),
) as Record<PeriodEdgeKind, { edge: "start" | "end"; grain: PeriodGrain }>;
export const PERIOD_EDGE_KINDS = Object.keys(PERIOD_EDGES) as PeriodEdgeKind[];
export const periodEdge = (kind: PeriodEdgeKind) => PERIOD_EDGES[kind];
export const isPeriodEdge = (expr: TimeExpr): expr is PeriodEdgeExpr =>
  Object.hasOwn(PERIOD_EDGES, expr.kind);

const amount = z.number().int().min(-1200).max(1200);
const dateString = z.string().regex(DATE_RE).refine(isValidIsoDate, "不是有效的日历日期");
const monthString = z.string().regex(MONTH_RE);
const quarter = /^(\d{4})-Q([1-4])$/;

const pointString = z.union([
  dateString,
  monthString,
  z.string().regex(quarter),
  z.string().regex(year),
]);

export const EventTimeExprSchema: z.ZodType<EventTimeExpr> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("event_col"), column: z.string().min(1) }),
    z.strictObject({
      kind: z.literal("shift_event"),
      of: EventTimeExprSchema,
      amount,
      unit,
    }),
  ]),
);

export const TimeExprSchema: z.ZodType<TimeExpr> = z.lazy(() =>
  z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("clock") }),
    z.strictObject({ kind: z.enum(PERIOD_EDGE_KINDS), of: TimeExprSchema }),
    z.strictObject({ kind: z.literal("shift"), of: TimeExprSchema, amount, unit }),
    z.strictObject({ kind: z.literal("event_col"), column: z.string().min(1) }),
    z.strictObject({ kind: z.literal("shift_event"), of: EventTimeExprSchema, amount, unit }),
    z.strictObject({ kind: z.literal("literal_date"), value: dateString }),
    z.strictObject({ kind: z.literal("literal_month"), value: monthString }),
    z.strictObject({
      kind: z.literal("literal_year"),
      value: z.number().int().min(1900).max(2200),
    }),
    z.strictObject({ kind: z.literal("param_ref"), param: z.string().min(1) }),
  ]),
);

export const TimeBindingSchema: z.ZodType<TimeBinding> = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("at"), point: TimeExprSchema }),
  z.strictObject({ mode: z.literal("during"), from: TimeExprSchema, to: TimeExprSchema }),
  z.strictObject({ mode: z.literal("latest_on_or_before"), point: TimeExprSchema }),
  z.strictObject({ mode: z.literal("all_history") }),
]);

export const ClockSpecSchema: z.ZodType<ClockSpec> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("point"), at: pointString }),
  z.strictObject({ kind: z.literal("latest") }),
  z.strictObject({ kind: z.literal("series"), points: z.array(pointString).min(1) }),
  z.strictObject({
    kind: z.literal("range"),
    from: pointString,
    to: pointString,
    grain: z.enum(["week", "month", "quarter", "year"]),
  }),
]);

export const HorizonGuardSchema: z.ZodType<HorizonGuard> = z.strictObject({
  anchor_col: z.string().min(1),
  amount: z.number().int().min(1).max(1200),
  unit,
  policy: z.enum(["exclude_immature", "flag_immature"]),
  flag_column: z.string().optional(),
});

export type TimeExprClass = "clock_rel" | "event_rel" | "absolute" | "param";

/** Classifies by the innermost anchor; a projection of `τ` stays clock-relative. */
export function classifyTimeExpr(expr: TimeExpr): TimeExprClass {
  if (isPeriodEdge(expr)) return classifyTimeExpr(expr.of);
  switch (expr.kind) {
    case "clock":
      return "clock_rel";
    case "shift":
      return classifyTimeExpr(expr.of);
    case "event_col":
    case "shift_event":
      return "event_rel";
    case "param_ref":
      return "param";
    default:
      return "absolute";
  }
}

export function timeExprParams(expr: TimeExpr): string[] {
  if (expr.kind === "param_ref") return [expr.param];
  if ("of" in expr && expr.kind !== "shift_event") return timeExprParams(expr.of);
  return [];
}

export function eventColumns(expr: TimeExpr): string[] {
  if (expr.kind === "event_col") return [expr.column];
  if ("of" in expr) return eventColumns(expr.of);
  return [];
}

// Date arithmetic below runs on UTC calendar days and mirrors DuckDB: month shifts clamp to the
// last valid day of the target month.
interface Ymd {
  y: number;
  m: number;
  d: number;
}
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
export const formatDate = ({ y, m, d }: Ymd) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export function parseDate(value: string): Ymd {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  return { y, m, d };
}
function addMonths({ y, m, d }: Ymd, n: number): Ymd {
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return { y: ny, m: nm, d: Math.min(d, daysInMonth(ny, nm)) };
}
function addDays(v: Ymd, n: number): Ymd {
  const t = new Date(Date.UTC(v.y, v.m - 1, v.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
export function shiftDate(value: string, n: number, u: TimeUnit): string {
  const v = parseDate(value);
  if (u === "day") return formatDate(addDays(v, n));
  return formatDate(addMonths(v, u === "year" ? n * 12 : n));
}
export const endOfMonth = (value: string) => {
  const { y, m } = parseDate(value);
  return formatDate({ y, m, d: daysInMonth(y, m) });
};
export const startOfMonth = (value: string) => `${value.slice(0, 7)}-01`;
const startOfYear = (value: string) => `${value.slice(0, 4)}-01-01`;

/** Month points denote the month end; year points denote December 31. */
export function pointToDate(value: string | number): string {
  if (typeof value === "number" || year.test(value)) return `${pad(Number(value), 4)}-12-31`;
  const q = quarter.exec(value);
  if (q) return endOfMonth(`${q[1]}-${pad(Number(q[2]) * 3)}-01`);
  if (MONTH_RE.test(value)) return endOfMonth(`${value}-01`);
  return value;
}

/** Lower bound for coarse period literals: month points denote day 1, years denote January 1. */
export function pointToStartDate(value: string | number): string {
  if (typeof value === "number" || year.test(value)) return `${pad(Number(value), 4)}-01-01`;
  const q = quarter.exec(value);
  if (q) return `${q[1]}-${pad(Number(q[2]) * 3 - 2)}-01`;
  if (MONTH_RE.test(value)) return `${value}-01`;
  return value;
}

export type ParamTimeType = "date" | "month" | "year";
export function paramValueToDate(
  type: ParamTimeType,
  value: unknown,
  bound: "start" | "end" = "end",
): string {
  const toDate = bound === "start" ? pointToStartDate : pointToDate;
  if (type === "year" && typeof value === "number") return toDate(value);
  if (type === "month" && typeof value === "string" && MONTH_RE.test(value)) return toDate(value);
  if (type === "date" && typeof value === "string" && DATE_RE.test(value) && isValidIsoDate(value))
    return value;
  throw new TypeError(`Invalid ${type} parameter value`);
}

export interface TimeEvalContext {
  clock: string;
  params: Record<string, string>;
  paramStarts?: Record<string, string>;
}

/** Evaluates a clock-relative or absolute expression in JS; event-relative input is a caller bug. */
export function evalTimeExpr(
  expr: TimeExpr,
  ctx: TimeEvalContext,
  bound: "start" | "end" = "end",
): string {
  if (isPeriodEdge(expr)) {
    const { edge, grain } = periodEdge(expr.kind);
    const of = evalTimeExpr(expr.of, ctx, "end");
    return edge === "start" ? periodStart(of, grain) : periodEnd(of, grain);
  }
  switch (expr.kind) {
    case "clock":
      return ctx.clock;
    case "shift":
      return shiftDate(evalTimeExpr(expr.of, ctx, bound), expr.amount, expr.unit);
    case "literal_date":
      return expr.value;
    case "literal_month":
    case "literal_year":
      return bound === "start" ? pointToStartDate(expr.value) : pointToDate(expr.value);
    case "param_ref": {
      const value =
        bound === "start"
          ? ((ctx.paramStarts && own(ctx.paramStarts, expr.param)) ?? own(ctx.params, expr.param))
          : own(ctx.params, expr.param);
      if (value === undefined) throw new TypeError(`Unbound time parameter ${expr.param}`);
      return value;
    }
    default:
      throw new TypeError("Event-relative time cannot be evaluated without a record");
  }
}

export function watermarkDate(watermark: string): string {
  return pointToDate(watermark);
}

const MAX_CLOCK_POINTS = 240;

function labelFor(value: string, grain: "month" | "quarter" | "year" | "point"): string {
  if (grain === "year") return value.slice(0, 4);
  if (grain === "quarter")
    return `${value.slice(0, 4)}-Q${Math.ceil(Number(value.slice(5, 7)) / 3)}`;
  return value;
}

function clockError(message: string): KernelError {
  return new KernelError([
    diagnostic(
      "CLOCK_INVALID",
      "",
      message,
      "请使用 YYYY、YYYY-Q1 至 YYYY-Q4、YYYY-MM 或 YYYY-MM-DD 时点，且范围起点不晚于终点",
    ),
  ]);
}

export function parseClockShorthand(raw: unknown): ParsedClockShorthand {
  let spec = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    const trailing = /^last_([1-9]\d*)_(months?|years?)$/.exec(text);
    if (trailing) {
      const count = Number(trailing[1]);
      const unit = trailing[2]!.startsWith("month") ? "month" : "year";
      if (count > (unit === "month" ? 60 : 10))
        throw clockError("相对观察时钟最多支持 60 个月或 10 年");
      return { kind: "trailing", count, unit };
    }
    if (text.includes("..")) {
      const [from, to, extra] = text.split("..");
      if (!from || !to || extra !== undefined || !MONTH_RE.test(from) || !MONTH_RE.test(to))
        throw clockError("观察月份范围须使用 YYYY-MM..YYYY-MM");
      if (from > to) throw clockError("观察时钟范围起点晚于终点");
      spec = { kind: "range", from, to, grain: "month" };
    } else spec = text === "latest" ? { kind: "latest" } : { kind: "point", at: text };
  } else if (Array.isArray(raw)) spec = { kind: "series", points: raw };
  const parsed = ClockSpecSchema.safeParse(spec);
  if (!parsed.success) throw clockError("观察时钟定义不合法");
  return { kind: "clock", clock: parsed.data };
}

export function shiftComparisonClock(points: readonly string[], kind: "yoy" | "mom"): ClockSpec {
  if (!points.length) throw clockError("对比时钟至少需要一个观察时点");
  const shifted = points.map((point) => {
    if (!pointString.safeParse(point).success)
      throw clockError("对比时钟需要有效的年份、季度、月份或日期");
    if (year.test(point) && kind === "mom")
      throw clockError("年份粒度仅支持同比（yoy），不支持环比（mom）");
    if (quarter.test(point))
      return labelFor(
        shiftDate(pointToStartDate(point), kind === "yoy" ? -12 : -3, "month"),
        "quarter",
      );
    const date = shiftDate(pointToStartDate(point), -1, kind === "yoy" ? "year" : "month");
    return date.slice(0, point.length);
  });
  return shifted.length === 1
    ? { kind: "point", at: shifted[0]! }
    : { kind: "series", points: shifted };
}

/**
 * Resolves a clock specification into ordered observation points. `anchorWatermark` is the
 * watermark `latest` resolves to (see `latestWatermark`).
 */
export function resolveClock(spec: ClockSpec, anchorWatermark: string | undefined): ClockPoint[] {
  const parsed = ClockSpecSchema.safeParse(spec);
  if (!parsed.success) throw clockError("观察时钟定义不合法");
  const point = (value: string): ClockPoint => ({ date: pointToDate(value), label: value });
  let points: ClockPoint[];
  switch (spec.kind) {
    case "point":
      points = [point(spec.at)];
      break;
    case "latest":
      if (!anchorWatermark) throw clockError("主数据源缺少水位线，无法解析最新观察时点");
      points = [point(anchorWatermark)];
      break;
    case "series":
      points = spec.points.map(point);
      break;
    case "range": {
      if (spec.grain === "week") {
        if (!DATE_RE.test(spec.from) || !DATE_RE.test(spec.to))
          throw clockError("按周观察时钟范围须使用精确日期 YYYY-MM-DD");
        if (spec.from > spec.to) throw clockError("观察时钟范围起点晚于终点");
        points = [];
        for (let cursor = spec.from; cursor <= spec.to; cursor = shiftDate(cursor, 7, "day")) {
          points.push({ date: cursor, label: cursor });
          if (points.length > MAX_CLOCK_POINTS) break;
        }
        break;
      }
      const step = spec.grain === "month" ? 1 : spec.grain === "quarter" ? 3 : 12;
      const end = startOfMonth(pointToDate(spec.to));
      let cursor = startOfMonth(pointToDate(spec.from));
      if (spec.grain === "quarter") {
        const { y, m } = parseDate(cursor);
        cursor = formatDate({ y, m: Math.ceil(m / 3) * 3, d: 1 });
      } else if (spec.grain === "year") cursor = `${cursor.slice(0, 4)}-12-01`;
      if (cursor > end && spec.grain === "month") throw clockError("观察时钟范围起点晚于终点");
      points = [];
      while (cursor <= end) {
        const date = endOfMonth(cursor);
        points.push({ date, label: labelFor(cursor.slice(0, 7), spec.grain) });
        if (points.length > MAX_CLOCK_POINTS) break;
        cursor = shiftDate(cursor, step, "month");
      }
      if (points.length === 0) throw clockError("观察时钟范围内没有完整的时点");
      break;
    }
  }
  const labels = new Set(points.map((p) => p.label));
  const dates = new Set(points.map((p) => p.date));
  if (labels.size !== points.length || dates.size !== points.length)
    throw clockError("观察时点重复或解析到同一截止日");
  if (points.length > MAX_CLOCK_POINTS) throw clockError(`观察时点超过 ${MAX_CLOCK_POINTS} 个`);
  return points.toSorted((a, b) => a.date.localeCompare(b.date));
}

/** Resolves an artifact's clock pin; relative pins move with the publication, fixed pins never do. */
export function resolveClockPin(
  pin: SavedArtifactSpec["clock_pin"],
  anchorWatermark: string | undefined,
): ClockSpec {
  if (pin.mode === "fixed" && pin.spec.kind === "latest")
    throw clockError("固定观察时钟必须是具体时点，不能是 latest");
  if (pin.mode === "fixed") return pin.spec;
  if (pin.spec.kind === "latest") return { kind: "latest" };
  if (!anchorWatermark) throw clockError("主数据源缺少水位线，无法解析相对观察时钟");
  const last = pointToDate(anchorWatermark).slice(0, 7);
  const months = pin.spec.unit === "year" ? 12 : 1;
  const points: string[] = [];
  for (let i = pin.spec.count - 1; i >= 0; i--)
    points.push(shiftDate(`${last}-01`, -i * months, "month").slice(0, 7));
  return { kind: "series", points };
}

export function periodStart(value: string, grain: TimeGrain): string {
  switch (grain) {
    // A wave is an irregular observation dated by its own day.
    case "day":
    case "wave":
      return value;
    case "week":
      return shiftDate(value, -((new Date(value).getUTCDay() + 6) % 7), "day");
    case "month":
      return startOfMonth(value);
    case "quarter":
      return pointToStartDate(labelFor(value, "quarter"));
    case "year":
      return startOfYear(value);
  }
}

export function periodEnd(value: string, grain: PeriodGrain): string {
  const start = periodStart(value, grain);
  if (grain === "week") return shiftDate(start, 6, "day");
  const months = { month: 1, quarter: 3, year: 12 }[grain];
  return shiftDate(shiftDate(start, months, "month"), -1, "day");
}

/** DuckDB date_sub counts complete months, clipping anniversaries to the shorter month's last day. */
export function elapsedUnits(from: string, to: string, unit: TimeUnit): number {
  if (from > to) return -elapsedUnits(to, from, unit) || 0;
  if (unit === "day") return (Date.parse(to) - Date.parse(from)) / 86400000;
  const a = parseDate(from),
    b = parseDate(to);
  let months = (b.y - a.y) * 12 + b.m - a.m;
  if (shiftDate(from, months, "month") > to) months--;
  return unit === "year" ? Math.floor(months / 12) : months;
}
