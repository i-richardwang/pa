import { z } from "zod";

const maxBuckets = 120;
function checkBucketCount(n: number) {
  if (n > maxBuckets) throw new RangeError(`Time axis exceeds ${maxBuckets} buckets`);
}
export const yearMonth = z.string().regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/);
const year = z.int().min(1000).max(9999);
export const calendarGrain = z.enum(["month", "quarter", "year", "total"]);
export type CalendarGrain = z.infer<typeof calendarGrain>;
const period = z
  .strictObject({ from: yearMonth, to: yearMonth })
  .refine((v) => v.from <= v.to, "Reversed month range");
export type Period = z.infer<typeof period>;
const custom = z
  .strictObject({ kind: z.literal("custom"), ...period.shape })
  .refine((v) => v.from <= v.to, "Reversed comparison range");
const compare = z.union([z.enum(["previous_period", "previous_year"]), custom]).optional();
const partialGrain = z.enum(["month", "quarter", "total"]);
export const observationSelection = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("latest") }),
  z.strictObject({ kind: z.literal("last_n"), count: z.int().positive() }),
  z.strictObject({
    kind: z.literal("occurrences"),
    ids: z
      .array(z.string().min(1))
      .min(1)
      .max(maxBuckets)
      .refine((ids) => new Set(ids).size === ids.length, "Repeated occurrence"),
  }),
  z.strictObject({
    kind: z.literal("occurrence"),
    id: z.string().min(1),
    compare_id: z.string().min(1).optional(),
  }),
  z.strictObject({ kind: z.literal("as_of"), date: z.iso.date() }),
  z
    .strictObject({
      kind: z.literal("trend"),
      from: z.iso.date().optional(),
      to: z.iso.date().optional(),
    })
    .refine((v) => !v.from || !v.to || v.from <= v.to, "Reversed observation range"),
]);
export const timeSpec = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("latest_month") }),
  z.strictObject({ kind: z.literal("month"), month: yearMonth, compare }),
  z.strictObject({
    kind: z.literal("quarter"),
    year,
    quarter: z.int().min(1).max(4),
    grain: z.enum(["month", "total"]).optional(),
    compare,
  }),
  z.strictObject({ kind: z.literal("year"), year, grain: partialGrain, compare }),
  z.strictObject({
    kind: z.literal("ytd"),
    grain: partialGrain,
    compare: z.union([z.literal("previous_year"), custom]).optional(),
  }),
  z.strictObject({
    kind: z.literal("trailing"),
    count: z.int().positive().max(9999),
    unit: z.enum(["month", "quarter", "year"]),
    grain: calendarGrain,
    compare,
  }),
  z
    .strictObject({ kind: z.literal("range"), ...period.shape, grain: calendarGrain, compare })
    .refine((v) => v.from <= v.to, "Reversed month range"),
  z.strictObject({ kind: z.literal("observation"), selection: observationSelection }),
]);
export type TimeSpec = z.infer<typeof timeSpec>;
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
export const windowSchema = z.union([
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
export interface Occurrence {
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
      if (!match) throw new Error(`Unknown occurrence: ${id}`);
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
  const grain = "grain" in spec ? (spec.grain ?? "total") : "total";
  const comparison = "compare" in spec ? spec.compare : undefined;
  const offset = comparison === "previous_year" ? 12 : ordinal(range.to) - ordinal(range.from) + 1;
  const comparisonRange = !comparison
    ? undefined
    : typeof comparison === "string"
      ? { from: atMonth(ordinal(range.from) - offset), to: atMonth(ordinal(range.to) - offset) }
      : { from: comparison.from, to: comparison.to };
  return {
    kind: "calendar" as const,
    range,
    buckets: expandTimeBuckets(range, grain),
    comparison: comparisonRange ? expandTimeBuckets(comparisonRange, grain) : undefined,
  };
}
export function roundHalfUp(value: number, decimals: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 20)
    throw new RangeError("Expected a finite value and 0–20 decimal places");
  const rounded = Number(
    new Intl.NumberFormat("en-US", {
      useGrouping: false,
      maximumFractionDigits: decimals,
      roundingMode: "halfExpand",
    }).format(value),
  );
  return rounded === 0 ? 0 : rounded;
}
