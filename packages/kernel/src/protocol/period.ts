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
