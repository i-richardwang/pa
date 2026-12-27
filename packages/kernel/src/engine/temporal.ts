import {
  ISO_DATE_RE as DATE_RE,
  isValidIsoDate,
  ISO_YEAR_RE,
  ISO_MONTH_RE as MONTH_RE,
  TimeUnitSchema as unit,
  type CalendarGrain,
  type TimeUnit,
} from "../protocol/schema_primitives.ts";
import { z } from "zod";
import { normalizeTimeComparison, type TimeComparison } from "../protocol/business_comparison.ts";
import {
  ClockPointSchema,
  clockError,
  IsoDateSchema,
  IsoMonthSchema,
  parseClockSpec,
  pointToDate,
  pointToStartDate,
  type ClockBinding,
  type ClockSpec,
} from "../protocol/clock.ts";
import { ISO_QUARTER_RE } from "../protocol/schema_primitives.ts";
import { type TimeGrain, own } from "../protocol/types.ts";

/** A date is its own day period, so only coarser grains have distinct edges. */
export type PeriodGrain = Exclude<CalendarGrain, "day">;
export type PeriodEdgeKind = `${"start" | "end"}_of_${PeriodGrain}`;
type PeriodEdgeExpr = { kind: PeriodEdgeKind; of: TimeExpr };
type ClockTimeExpr =
  | { kind: "clock" }
  | PeriodEdgeExpr
  | { kind: "shift"; of: TimeExpr; amount: number; unit: TimeUnit };
export type EventTimeExpr =
  | { kind: "event_col"; column: string }
  | { kind: "shift_event"; of: EventTimeExpr; amount: number; unit: TimeUnit };
type AbsoluteTimeExpr =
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
const EventTimeExprSchema: z.ZodType<EventTimeExpr> = z.lazy(() =>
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
    z.strictObject({ kind: z.literal("literal_date"), value: IsoDateSchema }),
    z.strictObject({ kind: z.literal("literal_month"), value: IsoMonthSchema }),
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

export const HorizonGuardSchema: z.ZodType<HorizonGuard> = z.strictObject({
  anchor_col: z.string().min(1),
  amount: z.number().int().min(1).max(1200),
  unit,
  policy: z.enum(["exclude_immature", "flag_immature"]),
  flag_column: z.string().optional(),
});

type TimeExprClass = "clock_rel" | "event_rel" | "absolute" | "param";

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

/**
 * Whether a time expression names one day rather than a whole month, quarter or year; `"clock"`
 * when it is as precise as the clock point. A shift keeps the precision of what it moves.
 */
export function namesDay(
  expr: TimeExpr,
  isDateParam: (param: string) => boolean,
): boolean | "clock" {
  switch (expr.kind) {
    case "shift":
      return namesDay(expr.of, isDateParam);
    case "clock":
      return "clock";
    case "param_ref":
      return isDateParam(expr.param);
    default:
      return expr.kind !== "literal_month" && expr.kind !== "literal_year";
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
const formatDate = ({ y, m, d }: Ymd) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
function parseDate(value: string): Ymd {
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
const startOfMonth = (value: string) => `${value.slice(0, 7)}-01`;
const startOfYear = (value: string) => `${value.slice(0, 4)}-01-01`;

type ParamTimeType = "date" | "month" | "year";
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

interface TimeEvalContext {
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

export function horizonWatermark(sources: string[], watermarks: Record<string, string>) {
  return sources
    .flatMap((id) => own(watermarks, id) ?? [])
    .map(watermarkDate)
    .toSorted()[0];
}

const MAX_CLOCK_POINTS = 240;

const RANGE_STEP = {
  week: { amount: 7, unit: "day" },
  month: { amount: 1, unit: "month" },
  quarter: { amount: 3, unit: "month" },
  year: { amount: 1, unit: "year" },
} as const;

/** Name of the period a date falls in; a week goes by the date itself. */
function labelFor(date: string, grain: PeriodGrain): string {
  if (grain === "year") return date.slice(0, 4);
  if (grain === "quarter") return `${date.slice(0, 4)}-Q${Math.ceil(Number(date.slice(5, 7)) / 3)}`;
  return grain === "month" ? date.slice(0, 7) : date;
}

/**
 * The clock of a period-over-period reference: each point moves back one year, or one of its own
 * periods. `spec` is the clock the points came from; a weekly one moves by whole weeks, so every
 * reference point keeps its weekday.
 */
export function shiftComparisonClock(
  points: readonly string[],
  comparison: TimeComparison,
  spec?: ClockSpec,
): { clock: ClockSpec; point_pairs: { current_label: string; reference_label: string }[] } {
  if (!points.length) throw clockError("对比时钟至少需要一个观察时点");
  const kind = normalizeTimeComparison(comparison);
  const weekly = spec?.kind === "range" && spec.grain === "week";
  const offset =
    typeof kind === "object" ? kind.shift : kind === "yoy" ? { years: -1 } : { months: -1 };
  const shift = (point: string): string => {
    if (!ClockPointSchema.safeParse(point).success)
      throw clockError("对比时钟需要有效的年份、季度、月份或日期");
    const quarter = ISO_QUARTER_RE.test(point);
    const year = ISO_YEAR_RE.test(point);
    if (year && kind === "mom")
      throw clockError("年份粒度仅支持同比，不支持环比", "请改用 yoy，或换用月份、季度时点");
    const months =
      "years" in offset ? offset.years * 12 : kind === "mom" && quarter ? -3 : offset.months;
    if ((quarter && months % 3) || (year && months % 12))
      throw clockError("偏移量须与观察粒度一致");
    // On a weekly axis, years span 52 observations and mom means the previous
    // observation. Longer calendar offsets must not silently change weekday.
    const start = pointToStartDate(point);
    const date = weekly
      ? shiftDate(start, 7 * (kind === "mom" ? -1 : Math.round((months * 52) / 12)), "day")
      : shiftDate(start, months, "month");
    if (!isValidIsoDate(date)) throw clockError("对照时点超出有效范围");
    return quarter ? labelFor(date, "quarter") : date.slice(0, point.length);
  };
  const point_pairs = points.map((current_label) => ({
    current_label,
    reference_label: shift(current_label),
  }));
  const shifted = point_pairs.map((p) => p.reference_label);
  const source = new Map<string, string>();
  for (const [i, target] of shifted.entries()) {
    const date = pointToDate(target);
    const earlier = source.get(date);
    if (earlier)
      throw clockError(
        `${kind === "yoy" ? "同比" : kind === "mom" ? "环比" : "指定时间"}平移后，观察时点「${earlier}」与「${points[i]}」都落到 ${date}，无法逐期一一对应`,
        "目标月份天数较少；请改用月份时点，或去掉其中一个月末日期",
      );
    source.set(date, points[i]!);
  }
  return {
    point_pairs,
    clock:
      shifted.length === 1
        ? { kind: "point", at: shifted[0]! }
        : { kind: "series", points: shifted },
  };
}

/** Observation points of a range: every period of `grain` whose end the range covers. */
function rangePoints({ from, to, grain }: ClockSpec & { kind: "range" }): ClockPoint[] {
  const lower = pointToStartDate(from);
  const upper = pointToDate(to);
  const points: ClockPoint[] = [];
  const step = RANGE_STEP[grain];
  let start = grain === "week" ? lower : periodStart(lower, grain);
  while (points.length <= MAX_CLOCK_POINTS) {
    const date = grain === "week" ? start : periodEnd(start, grain);
    if (date > upper) break;
    points.push({ date, label: labelFor(date, grain) });
    start = shiftDate(start, step.amount, step.unit);
  }
  return points;
}

/**
 * Resolves a clock specification into ordered observation points. `anchorWatermark` is the
 * watermark `latest` resolves to (see `latestWatermark`).
 */
export function resolveClock(raw: ClockSpec, anchorWatermark: string | undefined): ClockPoint[] {
  const spec = parseClockSpec(raw);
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
    case "range":
      points = rangePoints(spec);
      if (!points.length) throw clockError("观察时钟范围内没有完整的时点");
      break;
  }
  const labels = new Set(points.map((p) => p.label));
  const dates = new Set(points.map((p) => p.date));
  if (labels.size !== points.length || dates.size !== points.length)
    throw clockError("观察时点重复或解析到同一截止日");
  if (points.length > MAX_CLOCK_POINTS) throw clockError(`观察时点超过 ${MAX_CLOCK_POINTS} 个`);
  return points.toSorted((a, b) => a.date.localeCompare(b.date));
}

/** Resolves an artifact's clock pin; relative pins move with the publication, fixed pins never do. */
export function resolveClockPin(pin: ClockBinding, anchorWatermark: string | undefined): ClockSpec {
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

function periodEnd(value: string, grain: PeriodGrain): string {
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
