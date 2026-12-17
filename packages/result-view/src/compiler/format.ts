import type { ColumnFormat } from "../components/ViewModels.ts";

export const DEFAULT_DECIMALS = 1;

function isBlankCell(value: string | number | null | undefined): boolean {
  return value === null || value === undefined || String(value).trim() === "";
}

export function cellLabel(value: string | number | null | undefined): string {
  return isBlankCell(value) ? "—" : String(value);
}

// 仅标正负号不区分涨跌语义：模型未声明指标正负方向。
export function formatSignedDelta(
  value: number | null,
  format: ColumnFormat,
  decimals: number = DEFAULT_DECIMALS,
): string {
  if (value === null) return "—";
  const text = formatSeriesValue(value, format, decimals);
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
  if (format === "currency") return `¥${compact.format(value)}`;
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
  if (format === "integer") return Math.round(n).toLocaleString("en-US");
  if (format === "currency") {
    return `¥${n.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}`;
  }
  return n.toLocaleString("en-US", { maximumFractionDigits: decimals });
}
