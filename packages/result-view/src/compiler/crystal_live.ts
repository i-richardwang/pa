import {
  type ClockSpec,
  ClockSpecSchema,
  type CrystalBoxPayload,
  IDENT_RE,
  ISO_DATE_RE,
  ISO_MONTH_RE,
  type ParamDef,
  parseClockShorthand,
} from "@pa/kernel/protocol";

export type ParsedInput<T> = { ok: true; value: T } | { ok: false; hint: string };

type ClockView = Pick<CrystalBoxPayload, "clock" | "meta">;

const RANGE_SEPARATOR = /\s*(?:\.\.|~|至)\s*/;
const GRAIN_LABEL = { week: "按周", month: "按月", quarter: "按季", year: "按年" } as const;

export const TREND_MONTHS = [3, 6, 12] as const;
const CLOCK_PLACEHOLDER = "2026-11 或 2026-06..2026-11";

/** Clock in capsule form, without the “观察时点” prefix that `clockSummary` carries. */
export function clockValue({ clock, meta }: ClockView): string {
  switch (clock.kind) {
    case "point":
      return clock.at;
    case "latest":
      return meta.clock_points[0] ? `最新（${meta.clock_points[0]}）` : "最新";
    case "series":
      return clock.points.length > 3
        ? `${clock.points[0]} … ${clock.points.at(-1)}（${clock.points.length} 个）`
        : clock.points.join("、");
    case "range":
      return `${clock.from} 至 ${clock.to}（${GRAIN_LABEL[clock.grain]}）`;
  }
}

/** Clock as a standalone caption. */
export function clockSummary(clock: ClockSpec, points: string[]): string {
  const value = clockValue({ clock, meta: { clock_points: points } } as ClockView);
  if (clock.kind === "range") return value;
  return clock.kind === "latest"
    ? `最新观察时点${points[0] ? ` ${points[0]}` : ""}`
    : `观察时点 ${value}`;
}

/** The single point a card is anchored on, or collapses back to from a range or series. */
export function lastClockPoint({ clock, meta }: ClockView): string | undefined {
  const declared =
    clock.kind === "point"
      ? clock.at
      : clock.kind === "range"
        ? clock.to
        : clock.kind === "series"
          ? clock.points.at(-1)
          : undefined;
  return meta.clock_points.at(-1) ?? declared;
}

/** `YYYY-MM` month of the card's last observed point: where relative month windows end. */
export function anchorMonth(view: ClockView): string | undefined {
  const month = lastClockPoint(view)?.slice(0, 7);
  return month && ISO_MONTH_RE.test(month) ? month : undefined;
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + mon - 1 + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function trailingMonths(anchor: string, months: number): ClockSpec {
  return { kind: "range", from: shiftMonth(anchor, 1 - months), to: anchor, grain: "month" };
}

export function yearToDate(anchor: string): ClockSpec {
  return { kind: "range", from: `${anchor.slice(0, 4)}-01`, to: anchor, grain: "month" };
}

/** A typed clock: one point, a month range, or a date range read week by week. */
export function parseClockText(text: string): ParsedInput<ClockSpec> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, hint: "请输入观察时点" };
  const parts = trimmed === "最新" ? ["latest"] : trimmed.split(RANGE_SEPARATOR);
  const [from, to] = parts;
  if (parts.length === 2 && from && to && from > to) return { ok: false, hint: "起点不能晚于终点" };
  try {
    if (parts.length === 2 && ISO_DATE_RE.test(from ?? "") && ISO_DATE_RE.test(to ?? ""))
      return { ok: true, value: ClockSpecSchema.parse({ kind: "range", from, to, grain: "week" }) };
    const parsed = parts.length <= 2 ? parseClockShorthand(parts.join("..")) : undefined;
    if (parsed?.kind === "clock") return { ok: true, value: parsed.clock };
  } catch {
    // An unreadable clock gets the same format hint as an unsupported one.
  }
  return { ok: false, hint: `格式示例：${CLOCK_PLACEHOLDER}` };
}

const listOf = (text: string) =>
  text
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);

export function paramPlaceholder(def: ParamDef): string {
  switch (def.type) {
    case "number":
      return "数字";
    case "year":
      return "如 2025";
    case "month":
      return "如 2026-11";
    case "date":
      return "如 2026-11-30";
    case "boolean":
      return "是 / 否";
    case "string_list":
    case "number_list":
      return "多个取值用逗号分隔";
    case "dimensions":
      return "留空表示整体，多列用逗号分隔";
    default:
      return def.title;
  }
}

export function parseParamText(def: ParamDef, text: string): ParsedInput<unknown> {
  const trimmed = text.trim();
  if (def.type === "dimensions") {
    if (!trimmed || trimmed === "整体" || trimmed === "无") return { ok: true, value: [] };
    const values = listOf(trimmed);
    if (!values.length) return { ok: true, value: [] };
    if (!values.every((v) => IDENT_RE.test(v)))
      return { ok: false, hint: "维度列名须为小写 snake_case" };
    return { ok: true, value: [...new Set(values)] };
  }
  if (!trimmed) return { ok: false, hint: `请输入${def.title}` };
  const fail = { ok: false as const, hint: `${def.title}格式示例：${paramPlaceholder(def)}` };
  switch (def.type) {
    case "number": {
      const value = Number(trimmed);
      return Number.isFinite(value) ? { ok: true, value } : fail;
    }
    case "year":
      return /^\d{4}$/.test(trimmed) ? { ok: true, value: Number(trimmed) } : fail;
    case "month":
      return ISO_MONTH_RE.test(trimmed) ? { ok: true, value: trimmed } : fail;
    case "date":
      return ISO_DATE_RE.test(trimmed) ? { ok: true, value: trimmed } : fail;
    case "boolean":
      if (trimmed === "是" || trimmed === "true") return { ok: true, value: true };
      if (trimmed === "否" || trimmed === "false") return { ok: true, value: false };
      return fail;
    case "string_list": {
      const values = listOf(trimmed);
      return values.length ? { ok: true, value: values } : fail;
    }
    case "number_list": {
      const values = listOf(trimmed).map(Number);
      return values.length && values.every(Number.isFinite) ? { ok: true, value: values } : fail;
    }
    default:
      return { ok: true, value: trimmed };
  }
}
