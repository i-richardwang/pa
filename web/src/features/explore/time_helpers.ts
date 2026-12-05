import { monthLabel, monthRangeLabel } from "@pa/result-view";
import { type CalendarGrain, resolveTimeSpec, type TimeSpec, type Wave } from "@pa/semantic";

const YEAR_MONTH_RE = /^([1-9]\d{3})-(0[1-9]|1[0-2])$/;

export const GRAIN_LABELS: Record<CalendarGrain, string> = {
  total: "合计",
  month: "按月",
  quarter: "按季",
  year: "按年",
};

export const TRAILING_UNIT_LABELS: Record<"month" | "quarter" | "year", string> = {
  month: "个月",
  quarter: "个季度",
  year: "年",
};

export const OBSERVATION_MODE_LABELS: Record<
  Extract<TimeSpec, { kind: "observation" }>["selection"]["kind"],
  string
> = {
  latest: "最新期次",
  occurrence: "指定期次",
  last_n: "最近多期",
  occurrences: "自选多期",
  as_of: "截至日期",
  trend: "日期区间",
};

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

export type ComparisonOption = "none" | "previous_period" | "previous_year" | "custom";

export type PickerDialogMode =
  | { kind: "primary_month" }
  | { kind: "primary_range" }
  | { kind: "compare_month" }
  | { kind: "compare_range" }
  | null;

export function isValidYearMonth(value: string | undefined): value is string {
  return Boolean(value && YEAR_MONTH_RE.test(value));
}

export function shiftYearMonth(ym: string, deltaMonths: number): string {
  const match = ym.match(YEAR_MONTH_RE);
  if (!match) return ym;
  const total = Number(match[1]) * 12 + (Number(match[2]) - 1) + deltaMonths;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

export function allowedGrainsFor(time: TimeSpec): CalendarGrain[] {
  switch (time.kind) {
    case "quarter":
      return ["total", "month"];
    case "year":
    case "ytd":
      return ["total", "month", "quarter"];
    case "trailing":
    case "range":
      return ["total", "month", "quarter", "year"];
    default:
      return [];
  }
}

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

export function withCalendarGrain(time: TimeSpec, grain: CalendarGrain): TimeSpec {
  if (time.kind === "quarter") {
    if (grain === "month" || grain === "total") return { ...time, grain };
    return time;
  }
  if (time.kind === "year" || time.kind === "ytd") {
    if (grain === "month" || grain === "quarter" || grain === "total") return { ...time, grain };
    return time;
  }
  if (time.kind === "trailing" || time.kind === "range") {
    return { ...time, grain };
  }
  return time;
}

export function currentComparisonOption(time: TimeSpec): ComparisonOption {
  if (!("compare" in time) || !time.compare) return "none";
  if (typeof time.compare === "object") return "custom";
  return time.compare;
}

export function applyComparisonChange(
  time: TimeSpec,
  anchor: string,
  compare:
    | undefined
    | "previous_period"
    | "previous_year"
    | { kind: "custom"; from: string; to: string },
): TimeSpec {
  if (time.kind === "observation") return time;
  if (time.kind === "latest_month") {
    if (!compare) return time;
    return { kind: "month", month: anchor, compare };
  }
  if (time.kind === "ytd") {
    if (!compare) {
      const { compare: _removed, ...rest } = time;
      return rest;
    }
    if (compare === "previous_period") {
      return { ...time, compare: "previous_year" };
    }
    return { ...time, compare };
  }
  if (!compare) {
    const { compare: _removed, ...rest } = time;
    return rest;
  }
  return { ...time, compare };
}

export function formatTimeSummary(time: TimeSpec, anchor: string, waves?: readonly Wave[]): string {
  switch (time.kind) {
    case "latest_month":
      return isValidYearMonth(anchor) ? `最新月份（${monthLabel(anchor)}）` : "最新月份";
    case "month":
      return monthLabel(time.month);
    case "quarter":
      return `${time.year}年 Q${time.quarter}`;
    case "year":
      return `${time.year}年`;
    case "ytd":
      return "年初至今";
    case "trailing":
      return `近 ${time.count} ${TRAILING_UNIT_LABELS[time.unit]}`;
    case "range":
      return monthRangeLabel(time.from, time.to);
    case "observation": {
      const sel = time.selection;
      const findWave = (id: string) => waves?.find((w) => w.id === id);
      switch (sel.kind) {
        case "latest":
          return "最新期次";
        case "last_n":
          return `最近 ${sel.count} 期`;
        case "occurrences": {
          if (sel.ids.length === 1) {
            return findWave(sel.ids[0])?.title ?? "已选 1 个期次";
          }
          return `已选 ${sel.ids.length} 个期次`;
        }
        case "occurrence":
          return findWave(sel.id)?.title ?? "指定期次";
        case "as_of":
          return `截至 ${sel.date}`;
        case "trend":
          if (sel.from && sel.to) return `${sel.from} 至 ${sel.to}`;
          if (sel.from) return `${sel.from} 起`;
          if (sel.to) return `截至 ${sel.to}`;
          return "全部期次趋势";
      }
    }
  }
}

export function formatComparisonLabel(time: TimeSpec): string {
  if (!("compare" in time) || !time.compare) return "添加对比";
  if (time.compare === "previous_period") {
    return time.kind === "month" ? "对比上月" : "对比上一期";
  }
  if (time.compare === "previous_year") {
    return time.kind === "month" ? "对比去年同月" : "对比去年同期";
  }
  return `对比 ${monthRangeLabel(time.compare.from, time.compare.to)}`;
}

export function summarizeResolvedTime(
  time: TimeSpec,
  anchor: string,
  waves?: readonly Wave[],
): string {
  if (!isValidYearMonth(anchor)) return formatTimeSummary(time, anchor, waves);
  try {
    const resolved = resolveTimeSpec(time, { as_of_month: anchor, occurrences: waves ?? [] });
    if (resolved.kind === "observation") {
      const first = resolved.occurrences[0];
      const last = resolved.occurrences.at(-1);
      if (!first || !last) return "当前条件下无匹配观测期次";
      const primary =
        resolved.occurrences.length === 1
          ? `${first.title}（${first.date}）`
          : `${first.title} 至 ${last.title}（共 ${resolved.occurrences.length} 期）`;
      const cmp = resolved.comparison ? ` · 对比 ${resolved.comparison.title}` : "";
      return `观测期次：${primary}${cmp}`;
    }
    const primaryRange = monthRangeLabel(resolved.range.from, resolved.range.to);
    const bucketInfo =
      resolved.buckets.length === 1 ? "单个汇总期" : `共 ${resolved.buckets.length} 个分桶`;
    const cmpFirst = resolved.comparison?.[0];
    const cmpLast = resolved.comparison?.at(-1);
    const cmpText =
      cmpFirst && cmpLast ? ` · 对比 ${monthRangeLabel(cmpFirst.from, cmpLast.to)}` : "";
    return `解析期间：${primaryRange}（${bucketInfo}）${cmpText}`;
  } catch {
    return "所选期间超出可解析范围";
  }
}

export function defaultCustomComparisonRange(
  time: TimeSpec,
  anchor: string,
): { from: string; to: string } {
  if ("compare" in time && typeof time.compare === "object") {
    return { from: time.compare.from, to: time.compare.to };
  }
  if (time.kind === "month") {
    const prev = shiftYearMonth(time.month, -12);
    return { from: prev, to: prev };
  }
  if (time.kind === "latest_month") {
    const prev = shiftYearMonth(anchor, -12);
    return { from: prev, to: prev };
  }
  try {
    const resolved = resolveTimeSpec(time, { as_of_month: anchor });
    if (resolved.kind === "calendar") {
      return {
        from: shiftYearMonth(resolved.range.from, -12),
        to: shiftYearMonth(resolved.range.to, -12),
      };
    }
  } catch {
    // Fall back to anchor minus 12 months when current time spec cannot be resolved.
  }
  const prev = shiftYearMonth(anchor, -12);
  return { from: prev, to: prev };
}
