import { z } from "zod";
import {
  ISO_DATE_RE,
  ISO_MONTH_RE,
  ISO_QUARTER_RE,
  ISO_YEAR_RE,
  isValidIsoDate,
} from "./schema_primitives.ts";
import { diagnostic, KernelError } from "./types.ts";

export type ClockSpec =
  | { kind: "point"; at: string }
  | { kind: "latest" }
  | { kind: "series"; points: string[] }
  | { kind: "range"; from: string; to: string; grain: "week" | "month" | "quarter" | "year" };

type TrailingClock = { kind: "trailing"; count: number; unit: "month" | "year" };
type ParsedClockShorthand = { kind: "clock"; clock: ClockSpec } | TrailingClock;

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

export const IsoDateSchema = z
  .string()
  .regex(ISO_DATE_RE)
  .refine(isValidIsoDate, "不是有效的日历日期");
export const IsoMonthSchema = z.string().regex(ISO_MONTH_RE);
/** A year, quarter, month or day a clock observes. */
export const ClockPointSchema = z.union([
  IsoDateSchema,
  IsoMonthSchema,
  z.string().regex(ISO_QUARTER_RE),
  z.string().regex(ISO_YEAR_RE),
]);

const monthEnd = (year: string, month: number) =>
  new Date(Date.UTC(Number(year), month, 0)).toISOString().slice(0, 10);

/** Last day a clock point covers; the point observes its whole period from there. */
export function pointToDate(value: string | number): string {
  const point = String(value);
  if (ISO_YEAR_RE.test(point)) return `${point}-12-31`;
  const quarter = ISO_QUARTER_RE.exec(point);
  if (quarter) return monthEnd(quarter[1]!, Number(quarter[2]) * 3);
  if (ISO_MONTH_RE.test(point)) return monthEnd(point.slice(0, 4), Number(point.slice(5)));
  return point;
}

/** First day a clock point covers. */
export function pointToStartDate(value: string | number): string {
  const point = String(value);
  if (ISO_YEAR_RE.test(point)) return `${point}-01-01`;
  const quarter = ISO_QUARTER_RE.exec(point);
  if (quarter) return `${quarter[1]}-${String(Number(quarter[2]) * 3 - 2).padStart(2, "0")}-01`;
  return ISO_MONTH_RE.test(point) ? `${point}-01` : point;
}

const ClockRangeSchema = z
  .strictObject({
    kind: z.literal("range"),
    from: ClockPointSchema,
    to: ClockPointSchema,
    grain: z.enum(["week", "month", "quarter", "year"]),
  })
  .superRefine(({ from, to, grain }, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    if (pointToStartDate(from) > pointToDate(to)) issue("观察时钟范围起点晚于终点");
    if (grain === "week" && !(ISO_DATE_RE.test(from) && ISO_DATE_RE.test(to)))
      issue("按周观察时钟范围须使用精确日期 YYYY-MM-DD");
  });

export const ClockSpecSchema: z.ZodType<ClockSpec> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("point"), at: ClockPointSchema }),
  z.strictObject({ kind: z.literal("latest") }),
  z.strictObject({ kind: z.literal("series"), points: z.array(ClockPointSchema).min(1) }),
  ClockRangeSchema,
]);

export function clockError(
  message: string,
  suggestion = "请使用 YYYY、YYYY-Q1 至 YYYY-Q4、YYYY-MM 或 YYYY-MM-DD 时点，且范围起点不晚于终点",
): KernelError {
  return new KernelError([diagnostic("CLOCK_INVALID", "", message, suggestion)]);
}

/** Parses a clock, reporting any violation as one `CLOCK_INVALID`. */
export function parseClockSpec(raw: unknown): ClockSpec {
  const parsed = ClockSpecSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const rule = parsed.error.issues.find((issue) => issue.code === "custom");
  throw clockError(rule?.message ?? "观察时钟定义不合法");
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
      if (!from || !to || extra !== undefined || !ISO_MONTH_RE.test(from) || !ISO_MONTH_RE.test(to))
        throw clockError("观察月份范围须使用 YYYY-MM..YYYY-MM");
      spec = { kind: "range", from, to, grain: "month" };
    } else spec = text === "latest" ? { kind: "latest" } : { kind: "point", at: text };
  } else if (Array.isArray(raw)) spec = { kind: "series", points: raw };
  return { kind: "clock", clock: parseClockSpec(spec) };
}
