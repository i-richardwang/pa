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

export const ClockSpecSchema: z.ZodType<ClockSpec> = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("point"), at: ClockPointSchema }),
  z.strictObject({ kind: z.literal("latest") }),
  z.strictObject({ kind: z.literal("series"), points: z.array(ClockPointSchema).min(1) }),
  z.strictObject({
    kind: z.literal("range"),
    from: ClockPointSchema,
    to: ClockPointSchema,
    grain: z.enum(["week", "month", "quarter", "year"]),
  }),
]);

export function clockError(message: string): KernelError {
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
      if (!from || !to || extra !== undefined || !ISO_MONTH_RE.test(from) || !ISO_MONTH_RE.test(to))
        throw clockError("观察月份范围须使用 YYYY-MM..YYYY-MM");
      if (from > to) throw clockError("观察时钟范围起点晚于终点");
      spec = { kind: "range", from, to, grain: "month" };
    } else spec = text === "latest" ? { kind: "latest" } : { kind: "point", at: text };
  } else if (Array.isArray(raw)) spec = { kind: "series", points: raw };
  const parsed = ClockSpecSchema.safeParse(spec);
  if (!parsed.success) throw clockError("观察时钟定义不合法");
  return { kind: "clock", clock: parsed.data };
}
