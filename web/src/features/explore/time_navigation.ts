import {
  allowedGrainsForTime,
  type CalendarGrain,
  resolveTimeSpec,
  timeCompareOf,
  timeGrainOf,
  type TimeSpec,
  type Wave,
  withCalendarGrain,
  withTimeCompare,
} from "@pa/semantic";
import { formatTimeSummary, shiftYearMonth } from "#/ui/kit/time_presentation";

// 数据按月汇总，故预设从「月」起步；每个预设对应一个以月计的窗口长度。
export const TIME_PRESETS = [
  { value: "1m", label: "月", months: 1 },
  { value: "3m", label: "季度", months: 3 },
  { value: "6m", label: "半年", months: 6 },
  { value: "1y", label: "年", months: 12 },
  { value: "2y", label: "2年", months: 24 },
  { value: "5y", label: "5年", months: 60 },
] as const;

export type TimePreset = (typeof TIME_PRESETS)[number]["value"];
export type TimePresetValue = TimePreset | "custom";

export const GRAIN_ORDER: readonly CalendarGrain[] = ["month", "quarter", "year", "total"];

export type CalendarTime = Exclude<TimeSpec, { kind: "observation" }>;
type ObservationSelection = Extract<TimeSpec, { kind: "observation" }>["selection"];

export type PeriodOption = { key: string; label: string; time: TimeSpec };

function monthIndex(ym: string): number {
  return Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
}

function windowOf(time: CalendarTime, anchor: string): { from: string; to: string } | undefined {
  try {
    const resolved = resolveTimeSpec(time, { as_of_month: anchor });
    return resolved.kind === "calendar" ? resolved.range : undefined;
  } catch {
    return undefined;
  }
}

function windowMonths(window: { from: string; to: string }): number {
  return monthIndex(window.to) - monthIndex(window.from) + 1;
}

function presetForMonths(months: number): TimePreset | undefined {
  return TIME_PRESETS.find((preset) => preset.months === months)?.value;
}

// 预设窗口的默认粒度：两年以内按月，五年按季，避免趋势线过密。
function presetGrain(months: number): CalendarGrain {
  return months > 24 ? "quarter" : "month";
}

function rollingTime(months: number, grain: CalendarGrain): CalendarTime {
  if (months === 1) return { kind: "latest_month" };
  if (months > 12 && months % 12 === 0) {
    return { kind: "trailing", count: months / 12, unit: "year", grain };
  }
  return { kind: "trailing", count: months, unit: "month", grain };
}

// 换窗口时沿用作者已选的粒度与对比；目标窗口不支持时退回默认。
function carry(next: CalendarTime, previous: TimeSpec, fallbackGrain: CalendarGrain): TimeSpec {
  const grain = timeGrainOf(previous);
  const keep = grain !== undefined && allowedGrainsForTime(next).includes(grain);
  return withTimeCompare(
    withCalendarGrain(next, keep ? grain : fallbackGrain),
    timeCompareOf(previous),
  );
}

// 新窗口沿用当前的粒度与对比；列级时间只取单个汇总期间。
export function adoptWindow(next: CalendarTime, current: TimeSpec, single = false): TimeSpec {
  return single
    ? withCalendarGrain(next, "total")
    : carry(next, current, timeGrainOf(next) ?? "month");
}

export function presetOf(time: TimeSpec, anchor: string): TimePresetValue | undefined {
  switch (time.kind) {
    case "observation":
      return undefined;
    case "latest_month":
    case "month":
      return "1m";
    case "quarter":
      return "3m";
    case "year":
    case "ytd":
      return "1y";
    case "trailing":
    case "range": {
      const window = windowOf(time, anchor);
      return (window && presetForMonths(windowMonths(window))) ?? "custom";
    }
  }
}

export function presetTime(preset: TimePreset, current: TimeSpec): TimeSpec {
  const months = TIME_PRESETS.find((entry) => entry.value === preset)?.months ?? 12;
  const grain = presetGrain(months);
  return carry(rollingTime(months, grain), current, grain);
}

function lastCompleteQuarter(anchor: string): { year: number; quarter: number } {
  const index = monthIndex(anchor) + 1;
  const quarterIndex = Math.floor(index / 3) - 1;
  return { year: Math.floor(quarterIndex / 4), quarter: (quarterIndex % 4) + 1 };
}

function lastCompleteYear(anchor: string): number {
  const year = Number(anchor.slice(0, 4));
  return anchor.endsWith("-12") ? year : year - 1;
}

// 下拉中的候选窗口：先列随数据滚动的窗口，再列最近完整的日历期间。
export function periodOptions(
  preset: TimePresetValue | "all",
  current: TimeSpec,
  anchor: string,
  single = false,
): PeriodOption[] {
  const quarter = lastCompleteQuarter(anchor);
  const year = lastCompleteYear(anchor);
  const candidates: Record<TimePreset, Array<{ label: string; time: CalendarTime }>> = {
    "1m": [{ label: "最新月份", time: { kind: "latest_month" } }],
    "3m": [
      { label: "近 3 个月", time: rollingTime(3, "month") },
      {
        label: `最近完整季度（${quarter.year}年 Q${quarter.quarter}）`,
        time: { kind: "quarter", ...quarter, grain: "month" },
      },
    ],
    "6m": [{ label: "近 6 个月", time: rollingTime(6, "month") }],
    "1y": [
      { label: "近 12 个月", time: rollingTime(12, "month") },
      { label: "年初至今", time: { kind: "ytd", grain: "month" } },
      { label: `最近完整年度（${year}年）`, time: { kind: "year", year, grain: "month" } },
    ],
    "2y": [{ label: "近 2 年", time: rollingTime(24, "month") }],
    "5y": [{ label: "近 5 年", time: rollingTime(60, "quarter") }],
  };
  const picked =
    preset === "all"
      ? TIME_PRESETS.flatMap((entry) => candidates[entry.value])
      : preset === "custom"
        ? []
        : candidates[preset];
  return picked.map(({ label, time }) => {
    const next = adoptWindow(time, current, single);
    return { key: periodKey(next), label, time: next };
  });
}

// 标识窗口本身，忽略粒度与对比，用于判断下拉中的当前项。
export function periodKey(time: TimeSpec): string {
  switch (time.kind) {
    case "latest_month":
    case "ytd":
      return time.kind;
    case "month":
      return `month:${time.month}`;
    case "quarter":
      return `quarter:${time.year}:${time.quarter}`;
    case "year":
      return `year:${time.year}`;
    case "trailing":
      return `trailing:${time.count * { month: 1, quarter: 3, year: 12 }[time.unit]}`;
    case "range":
      return `range:${time.from}..${time.to}`;
    case "observation":
      return time.selection.kind === "occurrence"
        ? `observation:${time.selection.id}`
        : `observation:${time.selection.kind}`;
  }
}

export function periodLabel(time: TimeSpec, anchor: string, waves: readonly Wave[]): string {
  return time.kind === "latest_month" ? "最新月份" : formatTimeSummary(time, { anchor, waves });
}

// 对比期次与当前期次相同时没有意义，此时去掉对比。
function occurrenceTime(id: string, compareId: string | undefined): TimeSpec {
  return {
    kind: "observation",
    selection: {
      kind: "occurrence",
      id,
      ...(compareId !== undefined && compareId !== id ? { compare_id: compareId } : {}),
    },
  };
}

export const OBSERVATION_LATEST: TimeSpec = { kind: "observation", selection: { kind: "latest" } };

// 「最新期次」不带对比，对比期次时只列出具体期次，切换期次保留对比。
export function observationOptions(
  selection: ObservationSelection,
  waves: readonly Wave[],
): PeriodOption[] {
  const compareId = selection.kind === "occurrence" ? selection.compare_id : undefined;
  const pinned = [...waves].reverse().map((wave) => {
    const time = occurrenceTime(wave.id, compareId);
    return { key: periodKey(time), label: wave.title, time };
  });
  return compareId === undefined
    ? [
        { key: periodKey(OBSERVATION_LATEST), label: "最新期次", time: OBSERVATION_LATEST },
        ...pinned,
      ]
    : pinned;
}

function stepObservation(
  selection: ObservationSelection,
  direction: -1 | 1,
  waves: readonly Wave[],
): TimeSpec | undefined {
  const index =
    selection.kind === "latest"
      ? waves.length - 1
      : selection.kind === "occurrence"
        ? waves.findIndex((wave) => wave.id === selection.id)
        : -1;
  if (index < 0) return undefined;
  const wave = waves[index + direction];
  if (!wave) return undefined;
  const compareId = selection.kind === "occurrence" ? selection.compare_id : undefined;
  return wave === waves.at(-1) && (compareId === undefined || compareId === wave.id)
    ? OBSERVATION_LATEST
    : occurrenceTime(wave.id, compareId);
}

function shiftedWindow(
  time: CalendarTime,
  delta: number,
  anchor: string,
): CalendarTime | undefined {
  switch (time.kind) {
    case "latest_month":
      return delta < 0 ? { kind: "month", month: shiftYearMonth(anchor, delta) } : undefined;
    case "month":
      return { kind: "month", month: shiftYearMonth(time.month, delta) };
    case "quarter": {
      const index = time.year * 4 + time.quarter - 1 + delta;
      return {
        kind: "quarter",
        year: Math.floor(index / 4),
        quarter: (index % 4) + 1,
        grain: time.grain,
      };
    }
    case "year": {
      // 数据所在年份尚未结束，之后一期即年初至今。
      const year = time.year + delta;
      return year === Number(anchor.slice(0, 4))
        ? { kind: "ytd", grain: time.grain }
        : { kind: "year", year, grain: time.grain };
    }
    case "ytd":
      return delta < 0
        ? { kind: "year", year: Number(anchor.slice(0, 4)) - 1, grain: time.grain }
        : undefined;
    case "trailing":
    case "range": {
      const window = windowOf(time, anchor);
      if (!window) return undefined;
      const span = windowMonths(window) * delta;
      return {
        kind: "range",
        from: shiftYearMonth(window.from, span),
        to: shiftYearMonth(window.to, span),
        grain: time.grain,
      };
    }
  }
}

// 按当前窗口长度前后平移；回到数据最新期时恢复为滚动窗口，保存后仍随数据更新。
export function stepTime(
  time: TimeSpec,
  direction: -1 | 1,
  anchor: string,
  waves: readonly Wave[],
): TimeSpec | undefined {
  if (time.kind === "observation") return stepObservation(time.selection, direction, waves);
  const shifted = shiftedWindow(time, direction, anchor);
  const window = shifted && windowOf(shifted, anchor);
  if (!shifted || !window || window.to > anchor) return undefined;
  const months = windowMonths(window);
  const grain = timeGrainOf(time) ?? presetGrain(months);
  const rolling = window.to === anchor && (shifted.kind === "month" || shifted.kind === "range");
  return carry(rolling ? rollingTime(months, grain) : shifted, time, grain);
}

export function grainChoices(time: TimeSpec): CalendarGrain[] {
  const allowed = allowedGrainsForTime(time);
  return GRAIN_ORDER.filter((grain) => allowed.includes(grain));
}
