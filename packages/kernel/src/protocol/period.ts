import type { ClockSpec } from "./clock.ts";
import { ISO_DATE_RE, ISO_MONTH_RE, ISO_QUARTER_RE, ISO_YEAR_RE } from "./schema_primitives.ts";

/** A clock point split where it is read: its year, and the rest once the year is known. */
type Period = { year: string; rest: string };

function periodOf(point: string): Period | undefined {
  const [year = "", part = "", day = ""] = point.split("-");
  if (ISO_MONTH_RE.test(point)) return { year, rest: `${Number(part)}月` };
  if (ISO_DATE_RE.test(point)) return { year, rest: `${Number(part)}月${Number(day)}日` };
  if (ISO_QUARTER_RE.test(point)) return { year, rest: part };
  return ISO_YEAR_RE.test(point) ? { year, rest: "" } : undefined;
}

const RANGE = "..";

/**
 * A clock point in words, `2026-11` as 2026年11月, or a range written `2026-06..2026-11`; text that
 * is neither stays as it is.
 */
export function periodText(point: string): string {
  const [from = "", to, ...more] = point.split(RANGE);
  if (to !== undefined && more.length === 0 && periodOf(from) && periodOf(to))
    return spanText(from, to);
  const period = periodOf(point);
  if (!period) return point;
  const { year, rest } = period;
  return `${year}年${rest.startsWith("Q") ? ` ${rest}` : rest}`;
}

const POINT_IN_TEXT = /(?<![\d-])\d{4}-(?:\d{2}(?:-\d{2})?|Q[1-4])(?![\d-])/g;

/** A sentence whose clock points are put in words. */
export const periodsInText = (text: string): string => text.replace(POINT_IN_TEXT, periodText);

/** Two clock points in words; the year is named once where they share it. */
export function spanText(from: string, to: string): string {
  const [start, end] = [periodOf(from), periodOf(to)];
  if (!start || !end) return `${from} – ${to}`;
  const tail = start.year === end.year && end.rest ? end.rest : periodText(to);
  return `${periodText(from)} – ${tail}`;
}

/**
 * Axis labels of a run of clock points, of which only those in `drawn` appear: the year is named
 * by the first one and wherever it changes, so the others stay short.
 */
export function axisPeriods(points: readonly string[], drawn: (index: number) => boolean) {
  let named: string | undefined;
  return points.map((point, i) => {
    const period = periodOf(point);
    if (!period || !drawn(i)) return periodText(point);
    const { year, rest } = period;
    if (year === named && rest) return rest;
    named = year;
    return periodText(point);
  });
}

/** The grain a range between two points written this way is read at. */
export function rangeGrain(
  point: string,
): Extract<ClockSpec, { kind: "range" }>["grain"] | undefined {
  if (ISO_DATE_RE.test(point)) return "week";
  if (ISO_MONTH_RE.test(point)) return "month";
  if (ISO_QUARTER_RE.test(point)) return "quarter";
  return ISO_YEAR_RE.test(point) ? "year" : undefined;
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + mon - 1 + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

const RUN_GRAIN = { week: "按周", month: "按月", quarter: "按季", year: "按年" } as const;

/** What the result is observed at, in words. A run of clocks reads as its two ends. */
export function clockSummary(clock: ClockSpec, points: readonly string[]): string {
  switch (clock.kind) {
    case "point":
      return periodText(clock.at);
    case "latest":
      return points[0] ? `最新 ${periodText(points[0])}` : "最新一期";
    case "range": {
      const span = spanText(clock.from, clock.to);
      // Two months read month by month say so themselves; two dates never do.
      const told = clock.grain !== "week" && clock.grain === rangeGrain(clock.from);
      return told ? span : `${span} · ${RUN_GRAIN[clock.grain]}`;
    }
    case "series": {
      const { points: listed } = clock;
      const [first = "", last = ""] = [listed[0], listed.at(-1)];
      const unbroken = listed.every((p, i) => i === 0 || p === shiftMonth(listed[i - 1]!, 1));
      if (unbroken && listed.length > 2) return spanText(first, last);
      return listed.length > 3
        ? `${spanText(first, last)}，共 ${listed.length} 期`
        : listed.map(periodText).join("、");
    }
  }
}
