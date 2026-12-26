import { z } from "zod";
export const TrustBadgeSchema = z.enum(["certified", "derived", "draft"]);
export type TrustBadge = z.infer<typeof TrustBadgeSchema>;
export const TRUST_BADGE_LABEL: Record<TrustBadge, string> = {
  certified: "官方认证",
  derived: "基于官方派生",
  draft: "探索草稿",
};
export const ScalarSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const ScalarTypeSchema = z.enum(["string", "number", "boolean", "date", "timestamp"]);
export const QuantityKindSchema = z.enum([
  "stock",
  "flow",
  "rate",
  "duration",
  "ordinal",
  "attribute",
]);
/** Raw numbers are in 'symbol' or, for percentages, fractions. Scale is for display only. */
export const ValueUnitSchema = z.union([
  z.literal("percent"),
  z.literal("number"),
  z.strictObject({
    symbol: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .regex(/^[^%％\r\n]+$/, "百分比请使用 percent"),
    scale: z.enum(["万", "亿"]).optional(),
  }),
]);
export type ValueUnit = z.infer<typeof ValueUnitSchema>;

/** Arithmetic always uses the base unit. A missing declaration cannot identify a known unit. */
export function sameValueUnit(a?: ValueUnit, b?: ValueUnit): boolean {
  return a === b || (typeof a === "object" && typeof b === "object" && a.symbol === b.symbol);
}
export const TimeUnitSchema = z.enum(["day", "month", "year"]);
export type TimeUnit = z.infer<typeof TimeUnitSchema>;
export const CalendarGrainSchema = z.enum(["day", "week", "month", "quarter", "year"]);
export type CalendarGrain = z.infer<typeof CalendarGrainSchema>;
export const TimeGrainSchema = z.enum([...CalendarGrainSchema.options, "wave"]);
export const ISO_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const ISO_QUARTER_RE = /^(\d{4})-Q([1-4])$/;
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x) =>
    isRecord(x)
      ? Object.fromEntries(Object.entries(x).toSorted(([a], [b]) => a.localeCompare(b)))
      : x,
  );

export const ISO_YEAR_RE = /^\d{4}$/;
const ISO_TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?)?$/;

/** True when `s` is a valid calendar ISO date or timestamp (rejects e.g. `2026-02-31`). */
export function isValidIsoDate(s: string): boolean {
  const m = ISO_TIMESTAMP_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== mo || dt.getUTCDate() !== d)
    return false;
  if (m[4] !== undefined) {
    const [hh, mm, ss] = [Number(m[4]), Number(m[5]), Number(m[6])];
    if (hh > 23 || mm > 59 || ss > 59) return false;
  }
  return true;
}

export const IDENT_RE = /^[a-z][a-z0-9_]*$/;
export const IdentSchema = z.string().regex(IDENT_RE, "必须为小写 ASCII snake_case 标识符");
/** Output columns also include kernel-internal ones, which start with an underscore. */
export const COLUMN_REF_RE = /^[a-z_][a-z0-9_]*$/;
export const DomainSchema = z.string().trim().min(1).max(60);
export const ColumnOrderSchema = z.strictObject({
  column: z.string().regex(COLUMN_REF_RE),
  direction: z.enum(["asc", "desc"]),
});
export const OrderSpecSchema = ColumnOrderSchema.extend({
  value: z.enum(["current", "delta", "abs_delta", "pct_change"]).optional(),
});
export const ordersComparison = (order: OrderSpec) => !!order.value && order.value !== "current";
export type OrderSpec = z.infer<typeof OrderSpecSchema>;

export const isCategorical = (scalar: z.infer<typeof ScalarTypeSchema>) =>
  scalar === "string" || scalar === "boolean";

export const ParamTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "date",
  "month",
  "year",
  "string_list",
  "number_list",
  "dimensions",
]);
export type ParamType = z.infer<typeof ParamTypeSchema>;
export interface ParamDef {
  name: string;
  type: ParamType;
  title: string;
  default?: unknown;
}
/** The recipe keeps the forwarding parameter. Only business arguments belong in a metric reference. */
export function metricParameters(params: readonly ParamDef[]) {
  const business = params.filter((p) => p.type !== "dimensions");
  const dimensions = params.filter((p) => p.type === "dimensions");
  return { business, dimensions, grouping: dimensions.length === 1 ? dimensions[0] : undefined };
}

export const ParamDefSchema: z.ZodType<ParamDef> = z.strictObject({
  name: IdentSchema,
  type: ParamTypeSchema,
  title: z.string().min(1),
  default: z.unknown().optional(),
});
