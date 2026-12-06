import type { TimeSpec } from "@pa/semantic";
import { isValidYearMonth } from "#/ui/kit/time_presentation";

export const TRAILING_PRESETS: ReadonlyArray<{
  label: string;
  count: number;
  unit: "month" | "quarter" | "year";
}> = [
  { label: "近 6 个月", count: 6, unit: "month" },
  { label: "近 12 个月", count: 12, unit: "month" },
  { label: "近 24 个月", count: 24, unit: "month" },
  { label: "近 4 个季度", count: 4, unit: "quarter" },
  { label: "近 3 年", count: 3, unit: "year" },
];

export type PickerDialogMode =
  | { kind: "primary_month" }
  | { kind: "primary_range" }
  | { kind: "compare_month" }
  | { kind: "compare_range" }
  | null;

export function defaultTimeForKind(
  kind: TimeSpec["kind"],
  anchor: string,
  single = false,
): TimeSpec {
  const safeAnchor = isValidYearMonth(anchor) ? anchor : "2026-01";
  const year = Number(safeAnchor.slice(0, 4));
  const month = Number(safeAnchor.slice(5, 7));
  const grain = single ? "total" : "month";
  switch (kind) {
    case "latest_month":
      return { kind: "latest_month" };
    case "month":
      return { kind: "month", month: safeAnchor };
    case "quarter":
      return { kind: "quarter", year, quarter: Math.ceil(month / 3), grain };
    case "year":
      return { kind: "year", year, grain };
    case "ytd":
      return { kind: "ytd", grain };
    case "trailing":
      return { kind: "trailing", count: 6, unit: "month", grain };
    case "range":
      return { kind: "range", from: `${safeAnchor.slice(0, 4)}-01`, to: safeAnchor, grain };
    case "observation":
      return { kind: "observation", selection: { kind: "latest" } };
  }
}
