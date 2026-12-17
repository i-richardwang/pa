import type {
  BaselineDeltaEntry,
  ClockSpec,
  CrystalBoxPayload,
  ParamDef,
  TrustBadge,
} from "@pa/kernel/protocol";

/** Compact structural handle of a card, handed to an agent for structural edits. */
export type CrystalAgentHandoff = {
  run_id: string;
  title: string;
  trust_badge: TrustBadge;
  unit_id: string;
  unit_version: string;
  clock: ClockSpec;
  params: Record<string, unknown>;
};

export type ParsedInput<T> = { ok: true; value: T } | { ok: false; hint: string };

type ClockView = Pick<CrystalBoxPayload, "clock" | "meta">;

const MONTH_PREFIX = /^(\d{4})-(0[1-9]|1[0-2])/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const RANGE_SEPARATOR = /\s*(?:\.\.|~|至)\s*/;
const GRAIN_LABEL = { week: "按周", month: "按月", quarter: "按季", year: "按年" } as const;

export const TREND_MONTHS = [6, 12] as const;
export const CLOCK_PLACEHOLDER = "2026-11 或 2026-06..2026-11";

export function agentHandoff(payload: CrystalBoxPayload): CrystalAgentHandoff {
  return {
    run_id: payload.run_id,
    title: payload.title,
    trust_badge: payload.trust_badge,
    unit_id: payload.unit_id,
    unit_version: payload.unit_version,
    clock: payload.clock,
    params: payload.params,
  };
}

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

/** `YYYY-MM` month a point or latest card can expand a monthly trend from. */
export function trendAnchor(view: ClockView): string | undefined {
  if (view.clock.kind !== "point" && view.clock.kind !== "latest") return undefined;
  const match = MONTH_PREFIX.exec(lastClockPoint(view) ?? "");
  return match ? `${match[1]}-${match[2]}` : undefined;
}

export function shiftMonth(month: string, delta: number): string {
  const [year, mon] = month.split("-").map(Number) as [number, number];
  const index = year * 12 + mon - 1 + delta;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function trailingMonths(anchor: string, months: number): ClockSpec {
  return { kind: "range", from: shiftMonth(anchor, 1 - months), to: anchor, grain: "month" };
}

const isPoint = (text: string) => MONTH.test(text) || DATE.test(text);

export function parseClockText(text: string): ParsedInput<ClockSpec> {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, hint: "请输入观察时点" };
  if (trimmed === "latest" || trimmed === "最新") return { ok: true, value: { kind: "latest" } };
  const parts = trimmed.split(RANGE_SEPARATOR);
  if (parts.length === 2) {
    const [from, to] = parts as [string, string];
    if (MONTH.test(from) && MONTH.test(to) && from <= to)
      return { ok: true, value: { kind: "range", from, to, grain: "month" } };
    if (DATE.test(from) && DATE.test(to) && from <= to)
      return { ok: true, value: { kind: "range", from, to, grain: "week" } };
  } else if (isPoint(trimmed)) return { ok: true, value: { kind: "point", at: trimmed } };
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
    default:
      return def.title;
  }
}

export function parseParamText(def: ParamDef, text: string): ParsedInput<unknown> {
  const trimmed = text.trim();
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
      return MONTH.test(trimmed) ? { ok: true, value: trimmed } : fail;
    case "date":
      return DATE.test(trimmed) ? { ok: true, value: trimmed } : fail;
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

const SIGN_MINUS = "−";
const signed = (value: number, text: string) =>
  value > 0 ? `+${text}` : value < 0 ? `${SIGN_MINUS}${text}` : text;
const decimals = (value: number, max: number) =>
  value.toLocaleString("zh-CN", { maximumFractionDigits: max });

/** Delta in percentage points for rates, otherwise in the measure's own unit. */
export function formatDelta(entry: BaselineDeltaEntry): { diff: string; change: string | null } {
  const abs = Math.abs(entry.diff);
  const diff =
    entry.quantity === "rate"
      ? `${signed(entry.diff, decimals(abs * 100, 1))} pp`
      : signed(entry.diff, decimals(abs, Number.isInteger(abs) ? 0 : 2));
  const change =
    entry.pct_change === null
      ? null
      : `${signed(entry.pct_change, decimals(Math.abs(entry.pct_change) * 100, 1))}%`;
  return { diff, change };
}
