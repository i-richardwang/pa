import {
  type ClockSpec,
  ClockSpecSchema,
  type CrystalBoxPayload,
  IDENT_RE,
  ISO_DATE_RE,
  ISO_MONTH_RE,
  isValidIsoDate,
  type ParamDef,
  parseClockShorthand,
  shiftMonth,
  rangeGrain,
} from "@pa/kernel/protocol";

export type ParsedInput<T> = { ok: true; value: T } | { ok: false; hint: string };

type ClockView = Pick<CrystalBoxPayload, "clock" | "meta">;

const RANGE_SEPARATOR = /\s*(?:\.\.|~|至)\s*/;

export const TREND_MONTHS = [3, 6, 12] as const;
const CLOCK_EXAMPLES = "2026-11、2026-Q4、2026，或区间 2026-06..2026-11";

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

export function trailingMonths(anchor: string, months: number): ClockSpec {
  return { kind: "range", from: shiftMonth(anchor, 1 - months), to: anchor, grain: "month" };
}

export function yearToDate(anchor: string): ClockSpec {
  return { kind: "range", from: `${anchor.slice(0, 4)}-01`, to: anchor, grain: "month" };
}

const CLOCK_FORMAT = { ok: false as const, hint: `格式示例：${CLOCK_EXAMPLES}` };

type RangeClock = Extract<ClockSpec, { kind: "range" }>;

function rangeBetween(from: string, to: string, current?: ClockSpec): ParsedInput<RangeClock> {
  const held = current?.kind === "range" ? current : undefined;
  if (held?.from === from && held.to === to) return { ok: true, value: held };
  const written = rangeGrain(from);
  if (!written || written !== rangeGrain(to)) return CLOCK_FORMAT;
  if (from > to) return { ok: false, hint: "起点不能晚于终点" };
  const grain = held && rangeGrain(held.from) === written ? held.grain : written;
  const value: RangeClock = { kind: "range", from, to, grain };
  return ClockSpecSchema.safeParse(value).success ? { ok: true, value } : CLOCK_FORMAT;
}

/**
 * A typed clock: one point, or a range between two points written alike. A range is read at the
 * grain its points are written in; over a card already showing such a range, at that range's grain.
 */
export function parseClockText(text: string, current?: ClockSpec): ParsedInput<ClockSpec> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, hint: "请输入观察时点" };
  const [from = "", to, ...extra] = trimmed.split(RANGE_SEPARATOR);
  if (extra.length > 0) return CLOCK_FORMAT;
  if (to !== undefined) return rangeBetween(from, to, current);
  try {
    const parsed = parseClockShorthand(from === "最新" ? "latest" : from);
    if (parsed.kind === "clock") return { ok: true, value: parsed.clock };
  } catch {
    // An unreadable clock gets the same format hint as an unsupported one.
  }
  return CLOCK_FORMAT;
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
      return ISO_DATE_RE.test(trimmed) && isValidIsoDate(trimmed)
        ? { ok: true, value: trimmed }
        : fail;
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
