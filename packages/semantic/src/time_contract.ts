import { z } from "zod";
import type { ValueFormat } from "./primitives.ts";

const maxBuckets = 120;
function checkBucketCount(n: number) {
  if (n > maxBuckets) throw new RangeError(`期间数不能超过 ${maxBuckets} 个`);
}
export const yearMonth = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);
const year = z.int().min(1000).max(9999);
const calendarGrain = z.enum(["total", "month", "quarter", "year"]);
export type CalendarGrain = z.infer<typeof calendarGrain>;
const orderedRange = (v: { from: string; to: string }) => v.from <= v.to;
const period = z
  .strictObject({ from: yearMonth, to: yearMonth })
  .refine(orderedRange, "起始月不得晚于结束月");
export type Period = z.infer<typeof period>;
const custom = z
  .strictObject({ kind: z.literal("custom"), ...period.shape })
  .refine(orderedRange, "对比期起始月不得晚于结束月");
const compare = z.union([z.enum(["previous_period", "previous_year"]), custom]).optional();
type CalendarCompare = NonNullable<z.infer<typeof compare>>;
const quarterGrain = calendarGrain.extract(["total", "month"]);
const partialGrain = calendarGrain.exclude(["year"]);
const totalGrain = calendarGrain.extract(["total"]);
const latestOccurrence = z.strictObject({ kind: z.literal("latest") });
const occurrence = z.strictObject({ kind: z.literal("occurrence"), id: z.string().min(1) });
const asOfOccurrence = z.strictObject({ kind: z.literal("as_of"), date: z.iso.date() });
const observationSelection = z.discriminatedUnion("kind", [
  latestOccurrence,
  z.strictObject({ kind: z.literal("last_n"), count: z.int().positive().max(maxBuckets) }),
  z.strictObject({
    kind: z.literal("occurrences"),
    ids: z
      .array(z.string().min(1))
      .min(1)
      .max(maxBuckets)
      .refine((ids) => new Set(ids).size === ids.length, "观测期次不能重复"),
  }),
  occurrence.extend({ compare_id: z.string().min(1).optional() }),
  asOfOccurrence,
  z
    .strictObject({
      kind: z.literal("trend"),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
    })
    .refine((v) => !v.from || !v.to || v.from <= v.to, "观测起始日期不得晚于结束日期"),
]);
const latestMonthWindow = z.strictObject({ kind: z.literal("latest_month") });
const monthWindow = z.strictObject({ kind: z.literal("month"), month: yearMonth });
const quarterWindow = z.strictObject({
  kind: z.literal("quarter"),
  year,
  quarter: z.int().min(1).max(4),
});
const yearWindow = z.strictObject({ kind: z.literal("year"), year });
const ytdWindow = z.strictObject({ kind: z.literal("ytd") });
const trailingWindow = z.strictObject({
  kind: z.literal("trailing"),
  count: z.int().positive().max(9999),
  unit: z.enum(["month", "quarter", "year"]),
});
const rangeWindow = period.safeExtend({ kind: z.literal("range") });
export const timeSpec = z.discriminatedUnion("kind", [
  latestMonthWindow.extend({ compare }),
  monthWindow.extend({ compare }),
  quarterWindow.extend({ grain: quarterGrain.optional(), compare }),
  yearWindow.extend({ grain: partialGrain, compare }),
  ytdWindow.extend({
    grain: partialGrain,
    compare: z.union([z.literal("previous_year"), custom]).optional(),
  }),
  trailingWindow.extend({ grain: calendarGrain, compare }),
  rangeWindow.safeExtend({ grain: calendarGrain, compare }),
  z.strictObject({
    kind: z.literal("observation"),
    selection: observationSelection.describe(
      "期次 id、ids 与 compare_id 取自 list_dimension_values",
    ),
  }),
]);
export const singlePeriodTime = z.discriminatedUnion("kind", [
  latestMonthWindow,
  monthWindow,
  quarterWindow.extend({ grain: totalGrain.optional() }),
  yearWindow.extend({ grain: totalGrain }),
  ytdWindow.extend({ grain: totalGrain }),
  trailingWindow.extend({ grain: totalGrain }),
  rangeWindow.safeExtend({ grain: totalGrain }),
  z.strictObject({
    kind: z.literal("observation"),
    selection: z
      .discriminatedUnion("kind", [latestOccurrence, occurrence, asOfOccurrence])
      .describe("期次 id 取自 list_dimension_values"),
  }),
]);
export type SinglePeriodTime = z.infer<typeof singlePeriodTime>;
export type TimeSpec = z.infer<typeof timeSpec>;
export function allowedGrainsForTime(spec: TimeSpec | null): CalendarGrain[] {
  switch (spec?.kind) {
    case "quarter":
      return [...quarterGrain.options];
    case "year":
    case "ytd":
      return [...partialGrain.options];
    case "trailing":
    case "range":
      return [...calendarGrain.options];
    default:
      return [];
  }
}

export function timeGrainOf(spec: TimeSpec | null): CalendarGrain | undefined {
  if (spec?.kind === "quarter") return spec.grain ?? "total";
  return spec && "grain" in spec ? spec.grain : undefined;
}

export function withCalendarGrain(spec: TimeSpec, grain: CalendarGrain): TimeSpec {
  switch (spec.kind) {
    case "quarter": {
      const parsed = quarterGrain.safeParse(grain);
      return parsed.success ? { ...spec, grain: parsed.data } : spec;
    }
    case "year":
    case "ytd": {
      const parsed = partialGrain.safeParse(grain);
      return parsed.success ? { ...spec, grain: parsed.data } : spec;
    }
    case "trailing":
    case "range":
      return { ...spec, grain };
    default:
      return spec;
  }
}

export function timeCompareOf(spec: TimeSpec | null): CalendarCompare | undefined {
  return spec && "compare" in spec ? spec.compare : undefined;
}

export function withTimeCompare(spec: TimeSpec, value: CalendarCompare | undefined): TimeSpec {
  if (spec.kind === "observation") return spec;
  if (!value) {
    const { compare: _, ...rest } = spec;
    return rest;
  }
  if (spec.kind === "ytd")
    return { ...spec, compare: value === "previous_period" ? "previous_year" : value };
  return { ...spec, compare: value };
}

function serializeCalendarParam(spec: Exclude<TimeSpec, { kind: "observation" }>): string {
  switch (spec.kind) {
    case "latest_month":
      return "latest_month";
    case "month":
      return `month:${spec.month}`;
    case "quarter":
      return `quarter:${spec.year}:${spec.quarter}${spec.grain ? `:${spec.grain}` : ""}`;
    case "year":
      return `year:${spec.year}:${spec.grain}`;
    case "ytd":
      return `ytd:${spec.grain}`;
    case "trailing":
      return `trailing:${spec.count}:${spec.unit}:${spec.grain}`;
    case "range":
      return `range:${spec.from}..${spec.to}:${spec.grain}`;
  }
}

function encodeOccurrence(id: string) {
  return encodeURIComponent(id).replaceAll("~", "%7E");
}

export function serializeTimeParam(spec: TimeSpec): string {
  if (spec.kind !== "observation") {
    const main = serializeCalendarParam(spec);
    const compare = spec.compare;
    if (!compare) return main;
    return `${main}|cmp:${typeof compare === "string" ? compare : `custom:${compare.from}..${compare.to}`}`;
  }
  const selection = spec.selection;
  switch (selection.kind) {
    case "latest":
      return "obs:latest";
    case "last_n":
      return `obs:last_n:${selection.count}`;
    case "occurrence":
      return `obs:occurrence:${encodeOccurrence(selection.id)}${selection.compare_id === undefined ? "" : `~${encodeOccurrence(selection.compare_id)}`}`;
    case "occurrences":
      return `obs:occurrences:${selection.ids.map(encodeOccurrence).join(",")}`;
    case "as_of":
      return `obs:as_of:${selection.date}`;
    case "trend":
      return `obs:trend:${selection.from ?? ""}..${selection.to ?? ""}`;
  }
}

function parseObservationParam(kind: string, value: string | undefined) {
  switch (kind) {
    case "latest":
      return value === undefined ? { kind } : undefined;
    case "last_n":
      return { kind, count: Number(value) };
    case "occurrence": {
      const parts = value?.split("~").map(decodeURIComponent);
      return parts && parts.length <= 2
        ? { kind, id: parts[0], ...(parts[1] !== undefined && { compare_id: parts[1] }) }
        : undefined;
    }
    case "occurrences":
      return { kind, ids: value?.split(",").map(decodeURIComponent) };
    case "as_of":
      return { kind, date: value };
    case "trend": {
      const parts = value?.split("..");
      if (parts?.length !== 2) return undefined;
      const [from, to] = parts;
      return { kind, ...(from && { from }), ...(to && { to }) };
    }
  }
}

function parseCalendarParam(tokens: string[]) {
  const [kind, a, b, c] = tokens;
  switch (kind) {
    case "latest_month":
      return tokens.length === 1 ? { kind } : undefined;
    case "month":
      return tokens.length === 2 ? { kind, month: a } : undefined;
    case "quarter":
      return tokens.length === 3 || tokens.length === 4
        ? { kind, year: Number(a), quarter: Number(b), ...(c !== undefined && { grain: c }) }
        : undefined;
    case "year":
      return tokens.length === 3 ? { kind, year: Number(a), grain: b } : undefined;
    case "ytd":
      return tokens.length === 2 ? { kind, grain: a } : undefined;
    case "trailing":
      return tokens.length === 4 ? { kind, count: Number(a), unit: b, grain: c } : undefined;
    case "range": {
      const parts = a?.split("..");
      return tokens.length === 3 && parts?.length === 2
        ? { kind, from: parts[0], to: parts[1], grain: b }
        : undefined;
    }
  }
}

export function parseTimeParam(raw: string | undefined): TimeSpec | null | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (value === "none") return null;
  const [main, comparison, ...extras] = value.split("|");
  if (extras.length || (comparison !== undefined && !comparison.startsWith("cmp:")))
    return undefined;
  const tokens = main.split(":");
  let candidate: unknown;
  if (tokens[0] === "obs") {
    if (comparison !== undefined || tokens.length < 2 || tokens.length > 3) return undefined;
    try {
      candidate = { kind: "observation", selection: parseObservationParam(tokens[1], tokens[2]) };
    } catch {
      return undefined;
    }
  } else {
    const calendar = parseCalendarParam(tokens);
    if (!calendar) return undefined;
    const choice = comparison?.slice(4);
    const custom = choice?.startsWith("custom:") ? choice.slice(7).split("..") : undefined;
    if (custom && custom.length !== 2) return undefined;
    candidate =
      choice === undefined
        ? calendar
        : {
            ...calendar,
            compare: custom ? { kind: "custom", from: custom[0], to: custom[1] } : choice,
          };
  }
  const parsed = timeSpec.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export const valueBasis = z.enum(["bucket_end", "whole_bucket", "ytd", "rolling"]);
export type ValueBasis = z.infer<typeof valueBasis>;
export const timeConstraints = z.strictObject({
  grain: z.literal("month").optional(),
  year_scoped: z.literal(true).optional(),
  comparison: z.literal("explicit_only").optional(),
  observation_dimension: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .optional(),
});
const windowSchema = z.union([
  z.enum(["selected", "ytd"]),
  z.strictObject({ rolling_months: z.int().positive() }),
]);
export const timeContract = z.strictObject({
  aggregation: z.enum(["last", "sum", "average", "recompute"]),
  window: windowSchema,
  value_basis: valueBasis.optional(),
  time_constraints: timeConstraints.optional(),
});
export type TimeContract = z.infer<typeof timeContract>;

function ordinal(month: string) {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1;
}
function atMonth(n: number) {
  return yearMonth.parse(`${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`);
}
export function nextMonth(ym: string): string {
  const n = ordinal(yearMonth.parse(ym)) + 1;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
}
export function expandTimeBuckets(range: Period, grain: CalendarGrain): Period[] {
  period.parse(range);
  if (grain === "total") return [range];
  const width = { month: 1, quarter: 3, year: 12 }[grain];
  const result: Period[] = [];
  const end = ordinal(range.to);
  checkBucketCount(Math.floor(end / width) - Math.floor(ordinal(range.from) / width) + 1);
  for (let start = ordinal(range.from); start <= end; ) {
    const stop = Math.min(end, start - (start % width) + width - 1);
    result.push({ from: atMonth(start), to: atMonth(stop) });
    start = stop + 1;
  }
  return result;
}
type CalendarSpec = Exclude<TimeSpec, { kind: "observation" }>;
function calendarRange(spec: CalendarSpec, anchor: string): Period {
  switch (spec.kind) {
    case "latest_month":
      return { from: anchor, to: anchor };
    case "month":
      return { from: spec.month, to: spec.month };
    case "year":
      return { from: `${spec.year}-01`, to: `${spec.year}-12` };
    case "quarter": {
      const start = spec.year * 12 + (spec.quarter - 1) * 3;
      return { from: atMonth(start), to: atMonth(start + 2) };
    }
    case "ytd":
      return { from: `${anchor.slice(0, 4)}-01`, to: anchor };
    case "trailing":
      return {
        from: atMonth(
          ordinal(anchor) - spec.count * { month: 1, quarter: 3, year: 12 }[spec.unit] + 1,
        ),
        to: anchor,
      };
    case "range":
      return { from: spec.from, to: spec.to };
  }
}
interface Occurrence {
  id: string;
  date: string;
}
export function resolveTimeSpec<T extends Occurrence>(
  input: TimeSpec,
  context: { as_of_month: string; occurrences?: readonly T[] },
) {
  const spec = timeSpec.parse(input);
  if (spec.kind === "observation") {
    const occurrences = [...(context.occurrences ?? [])].sort(
      (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
    );
    const selection = spec.selection;
    const byId = (id: string) => {
      const match = occurrences.find((v) => v.id === id);
      if (!match) throw new Error(`未知观测期次：${id}`);
      return match;
    };
    const selected =
      selection.kind === "last_n"
        ? occurrences.slice(-selection.count)
        : selection.kind === "occurrences"
          ? selection.ids
              .map(byId)
              .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
          : selection.kind === "trend"
            ? occurrences.filter(
                (v) =>
                  (!selection.from || v.date >= selection.from) &&
                  (!selection.to || v.date <= selection.to),
              )
            : selection.kind === "occurrence"
              ? [byId(selection.id)]
              : (selection.kind === "as_of"
                  ? occurrences.filter((v) => v.date <= selection.date)
                  : occurrences
                ).slice(-1);
    checkBucketCount(selected.length);
    return {
      kind: "observation" as const,
      occurrences: selected,
      comparison:
        selection.kind === "occurrence" && selection.compare_id
          ? byId(selection.compare_id)
          : undefined,
    };
  }
  const range = calendarRange(spec, yearMonth.parse(context.as_of_month));
  const grain = timeGrainOf(spec) ?? "total";
  const comparison = spec.compare;
  const offset = comparison === "previous_year" ? 12 : ordinal(range.to) - ordinal(range.from) + 1;
  const comparisonRange = !comparison
    ? undefined
    : typeof comparison === "string"
      ? { from: atMonth(ordinal(range.from) - offset), to: atMonth(ordinal(range.to) - offset) }
      : { from: comparison.from, to: comparison.to };
  const buckets = expandTimeBuckets(range, grain);
  const baseline = comparisonRange ? expandTimeBuckets(comparisonRange, grain) : undefined;
  checkBucketCount(buckets.length + (baseline?.length ?? 0));
  return { kind: "calendar" as const, range, buckets, comparison: baseline };
}

export function computeComparisonDelta(
  primary: number | null,
  comparison: number | null,
  format: ValueFormat,
): { value: number | null; format: ValueFormat } {
  const isRate = format === "percent" || format === "percentage_point";
  const deltaFormat = isRate ? "percentage_point" : "percent";
  if (
    primary === null ||
    comparison === null ||
    !Number.isFinite(primary) ||
    !Number.isFinite(comparison)
  )
    return { value: null, format: deltaFormat };
  const value = isRate ? primary - comparison : (primary - comparison) / Math.abs(comparison);
  return { value: Number.isFinite(value) ? value : null, format: deltaFormat };
}
