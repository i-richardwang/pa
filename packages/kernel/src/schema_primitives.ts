import { z } from "zod";
export const TrustBadgeSchema = z.enum(["certified", "derived", "draft"]);
export type TrustBadge = z.infer<typeof TrustBadgeSchema>;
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
export const TimeUnitSchema = z.enum(["day", "month", "year"]);
export type TimeUnit = z.infer<typeof TimeUnitSchema>;
export const CalendarGrainSchema = z.enum(["day", "week", "month", "quarter", "year"]);
export type CalendarGrain = z.infer<typeof CalendarGrainSchema>;
export const TimeGrainSchema = z.enum([...CalendarGrainSchema.options, "wave"]);
export const ISO_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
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
