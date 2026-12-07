import { monthLabel, monthRangeLabel } from "@pa/result-view";
import {
  type CalendarGrain,
  resolveTimeSpec,
  timeCompareOf,
  type TimeSpec,
  type Wave,
  yearMonth,
} from "@pa/semantic";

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

type ComparisonOption = "none" | "previous_period" | "previous_year" | "custom";

export function isValidYearMonth(value: string | undefined): value is string {
  return yearMonth.safeParse(value).success;
}

export function shiftYearMonth(ym: string, deltaMonths: number): string {
  if (!isValidYearMonth(ym)) return ym;
  const total = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5)) - 1 + deltaMonths;
  const year = Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  return `${year}-${String(month + 1).padStart(2, "0")}`;
}

export function currentComparisonOption(time: TimeSpec): ComparisonOption {
  const compare = timeCompareOf(time);
  return typeof compare === "object" ? "custom" : (compare ?? "none");
}

export function formatTimeSummary(
  time: TimeSpec | null,
  {
    anchor,
    waves,
    surface = "explore",
  }: {
    anchor?: string;
    waves?: readonly Wave[];
    surface?: "board" | "explore";
  } = {},
): string {
  if (!time) return "保持报告默认";
  const board = surface === "board";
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
      return `${board ? "最近" : "近"} ${time.count} ${TRAILING_UNIT_LABELS[time.unit]}`;
    case "range":
      return monthRangeLabel(time.from, time.to);
    case "observation": {
      const sel = time.selection;
      const findWave = (id: string) => waves?.find((w) => w.id === id);
      switch (sel.kind) {
        case "latest":
          return board ? "最新观测期次" : "最新期次";
        case "last_n":
          return `最近 ${sel.count} ${board ? "次观测" : "期"}`;
        case "occurrences": {
          if (!board && sel.ids.length === 1) {
            return findWave(sel.ids[0])?.title ?? "已选 1 个期次";
          }
          return `已选 ${sel.ids.length} 个期次`;
        }
        case "occurrence":
          return board
            ? `期次：${findWave(sel.id)?.title ?? sel.id}`
            : (findWave(sel.id)?.title ?? "指定期次");
        case "as_of":
          return `截至 ${sel.date}`;
        case "trend":
          if (sel.from && sel.to)
            return board ? `观测 ${sel.from} – ${sel.to}` : `${sel.from} 至 ${sel.to}`;
          if (sel.from) return `${board ? "观测 " : ""}${sel.from} 起`;
          if (sel.to) return `${board ? "观测" : ""}截至 ${sel.to}`;
          return board ? "全部观测趋势" : "全部期次趋势";
      }
    }
  }
}

export function formatComparisonLabel(
  time: TimeSpec | null,
  surface: "board" | "explore" = "explore",
): string {
  const compare = timeCompareOf(time);
  const board = surface === "board";
  if (!compare) return board ? "不比较" : "添加对比";
  if (typeof compare === "object") return `对比 ${monthRangeLabel(compare.from, compare.to)}`;
  const singleMonth = time?.kind === "month" || time?.kind === "latest_month";
  const period =
    compare === "previous_period"
      ? singleMonth
        ? "上月"
        : "上一期"
      : singleMonth
        ? "去年同月"
        : "去年同期";
  return board ? `与${period}比较` : `对比${period}`;
}

function describeResolvedTime(
  time: TimeSpec,
  anchor: string,
  waves?: readonly Wave[],
): { period: string; detail: string } {
  if (!isValidYearMonth(anchor)) {
    return { period: formatTimeSummary(time, { anchor, waves }), detail: "" };
  }
  try {
    const resolved = resolveTimeSpec(time, { as_of_month: anchor, occurrences: waves ?? [] });
    if (resolved.kind === "observation") {
      const first = resolved.occurrences[0];
      const last = resolved.occurrences.at(-1);
      if (!first || !last) return { period: "无匹配观测期次", detail: "" };
      const period =
        resolved.occurrences.length === 1
          ? `${first.title}（${first.date}）`
          : `${first.title} 至 ${last.title}（共 ${resolved.occurrences.length} 期）`;
      return {
        period,
        detail: resolved.comparison ? ` · 对比 ${resolved.comparison.title}` : "",
      };
    }
    const bucketInfo = resolved.buckets.length > 1 ? `（共 ${resolved.buckets.length} 期）` : "";
    const cmpFirst = resolved.comparison?.[0];
    const cmpLast = resolved.comparison?.at(-1);
    const cmpText =
      cmpFirst && cmpLast ? ` · 对比 ${monthRangeLabel(cmpFirst.from, cmpLast.to)}` : "";
    return {
      period: monthRangeLabel(resolved.range.from, resolved.range.to),
      detail: `${bucketInfo}${cmpText}`,
    };
  } catch {
    return { period: "所选期间暂不可用", detail: "" };
  }
}

export function summarizeResolvedTime(
  time: TimeSpec,
  anchor: string,
  waves?: readonly Wave[],
): string {
  const { period, detail } = describeResolvedTime(time, anchor, waves);
  return `${period}${detail}`;
}

// 仅主期间，例如「2025年12月—2026年11月」，用于标题下的副标题。
export function resolvedPeriodLabel(
  time: TimeSpec,
  anchor: string,
  waves?: readonly Wave[],
): string {
  return describeResolvedTime(time, anchor, waves).period;
}

export function defaultCustomComparisonRange(
  time: TimeSpec | null,
  anchor: string,
  seed: "board_range" | "prior_year",
): { from: string; to: string } {
  const compare = timeCompareOf(time);
  if (typeof compare === "object") return { from: compare.from, to: compare.to };
  if (seed === "board_range") {
    return time?.kind === "range"
      ? { from: time.from, to: time.to }
      : { from: `${anchor.slice(0, 4)}-01`, to: anchor };
  }

  if (time) {
    try {
      const resolved = resolveTimeSpec(time, { as_of_month: anchor });
      if (resolved.kind === "calendar") {
        return {
          from: shiftYearMonth(resolved.range.from, -12),
          to: shiftYearMonth(resolved.range.to, -12),
        };
      }
    } catch {
      return priorYearMonth(anchor);
    }
  }
  return priorYearMonth(anchor);
}

function priorYearMonth(anchor: string) {
  const month = shiftYearMonth(anchor, -12);
  return { from: month, to: month };
}
