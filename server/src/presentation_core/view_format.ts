import type { BusinessTime } from "../semantic_core/time_contract.js";
import { memberShortName } from "../semantic_core/member_name.js";
import type { ColumnFormat } from "../semantic_core/query_payload.js";

const TIME_KEYS = new Set(["year", "month"]);

export function columnFormat(column: string, formats?: Record<string, ColumnFormat>): ColumnFormat {
  return formats?.[column] ?? "number";
}

export const DEFAULT_DECIMALS = 1;

export function columnDecimals(column: string, decimals?: Record<string, number>): number {
  return decimals?.[column] ?? DEFAULT_DECIMALS;
}

export function isRateFormat(format: ColumnFormat | undefined): boolean {
  return (format ?? "number") !== "number";
}

export function isRateColumn(column: string, formats?: Record<string, ColumnFormat>): boolean {
  return isRateFormat(formats?.[column]);
}

export function isTimeColumn(column: string): boolean {
  return TIME_KEYS.has(memberShortName(column));
}

export function toNumber(value: string | number | null): number | null {
  if (value === null) return null;
  if (typeof value === "number") return value;
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function isBlankCell(value: string | number | null | undefined): boolean {
  return value === null || value === undefined || String(value).trim() === "";
}

// 轴与图例的显示名同时作为分组键，空值统一用占位符而非生成文案，避免与真实值重名。
export function cellLabel(value: string | number | null | undefined): string {
  return isBlankCell(value) ? "—" : String(value);
}

export function formatCell(
  value: string | number | null,
  column: string,
  format?: ColumnFormat,
  decimals: number = DEFAULT_DECIMALS,
): string {
  if (value === null) return "—";
  if (isTimeColumn(column)) return String(value);
  const n = toNumber(value);
  if (n === null) return String(value);
  if (format === "percent") return `${(n * 100).toFixed(decimals)}%`;
  if (format === "percentage_point") return `${(n * 100).toFixed(decimals)} pp`;
  if (Number.isInteger(n)) return n.toLocaleString("en-US");
  return n.toLocaleString("en-US", { maximumFractionDigits: decimals });
}

// 仅标正负号不区分涨跌语义：模型未声明指标正负方向。
export function formatSignedDelta(
  value: number | null,
  format: ColumnFormat,
  decimals: number = DEFAULT_DECIMALS,
): string {
  if (value === null) return "—";
  const text = formatCell(value, "", format, decimals);
  return value > 0 ? `+${text}` : text;
}

const compact = new Intl.NumberFormat("zh-CN", { notation: "compact" });

export function formatTick(
  value: number,
  format: ColumnFormat,
  decimals: number = DEFAULT_DECIMALS,
): string {
  if (format === "percent") return `${Number((value * 100).toFixed(decimals))}%`;
  if (format === "percentage_point") return `${Number((value * 100).toFixed(decimals))} pp`;
  return compact.format(value);
}

export function formatSeriesValue(
  value: unknown,
  format: ColumnFormat,
  decimals: number = DEFAULT_DECIMALS,
): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  if (format === "percent") return `${(n * 100).toFixed(decimals)}%`;
  if (format === "percentage_point") return `${(n * 100).toFixed(decimals)} pp`;
  return n.toLocaleString("en-US", { maximumFractionDigits: decimals });
}

export function compareCells(a: string | number | null, b: string | number | null): number {
  if (a === null) return b === null ? 0 : 1;
  if (b === null) return -1;
  const na = toNumber(a);
  const nb = toNumber(b);
  if (na !== null && nb !== null) return na - nb;
  return String(a).localeCompare(String(b), "zh-CN");
}

export function monthLabel(month: string): string {
  return `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
}

export function monthRangeLabel(from: string, to: string): string {
  return from === to ? monthLabel(from) : `${monthLabel(from)}—${monthLabel(to)}`;
}

export function windowSummary(time: BusinessTime): string {
  const { window } = time;
  if (window.kind === "current_month") {
    return window.month ? monthLabel(window.month) : "最新月份";
  }
  if (window.kind === "observation") {
    const { selection } = window;
    if (selection.kind === "occurrence") return `期次 ${selection.id}`;
    if (selection.kind === "as_of") return `截至 ${selection.date} 的最近一期`;
    return `${selection.from} 至 ${selection.to} 的调研期次`;
  }
  if (window.kind === "year_to_date") return "今年至今";
  if (window.kind === "trailing") {
    return `最近 ${window.count} ${window.unit === "month" ? "个月" : "年"}`;
  }
  return monthRangeLabel(window.from, window.to);
}
