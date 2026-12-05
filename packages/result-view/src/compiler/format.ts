import {
  formatRoundedNumber,
  type Bucket,
  type ColumnMetadata,
  type Dataset,
  type Period,
  type PresentationType,
  type Scalar,
  type ValueBasis,
  type ValueFormat,
} from "@pa/semantic";
import type { Cell, ColumnFormat, ObservationPeriod } from "../components/ViewModels.ts";

const TIME_KEYS = new Set(["year", "month", "bucket_idx"]);

export const valueBasisLabels = {
  bucket_end: "期末值",
  whole_bucket: "整个期间",
  ytd: "年初至今",
  rolling: "滚动期间",
} as const satisfies Record<ValueBasis, string>;

export const formatLabels = {
  integer: "整数",
  decimal: "小数",
  percent: "百分比",
  percentage_point: "百分点",
  currency: "金额",
} as const satisfies Record<ValueFormat, string>;

export const dimensionTypeLabels = {
  string: "文本",
  number: "数值",
  boolean: "布尔",
  date: "日期",
} as const satisfies Record<Dataset["dimensions"][number]["type"], string>;

export const chartTitles = {
  table: "表格",
  kpi: "指标卡",
  line: "折线图",
  bar: "柱状图",
  pie: "饼图",
} as const satisfies Record<PresentationType, string>;

export function toCell(value: Scalar | undefined): Cell {
  if (value === null || value === undefined) return null;
  if (typeof value === "boolean") return String(value);
  return value;
}

export function periodLabel(period?: Period): string {
  if (!period) return "—";
  return period.from === period.to ? period.to : `${period.from} 至 ${period.to}`;
}

export function bucketLabel(bucket?: Bucket): string {
  if (!bucket) return "—";
  return [
    bucket.kind === "comparison" && "对照",
    periodLabel(bucket),
    bucket.observation?.occurrence?.title,
    bucket.observation?.status === "no_release" && !bucket.observation?.occurrence && "尚未发布",
    bucket.observation?.status === "not_observed" && "未观测",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function formatValue(value: Scalar | undefined, col: ColumnMetadata): string {
  if (value == null) return "—";
  if (typeof value !== "number" || col.role !== "measure") return String(value);
  const formatted = formatRoundedNumber(value, col.format ?? "decimal", col.decimals, true);
  return (
    (col.format === "currency" ? "¥" : "") +
    formatted +
    (col.format === "percent" ? "%" : col.format === "percentage_point" ? " pp" : "")
  );
}

export function memberShortName(member: string): string {
  const dot = member.lastIndexOf(".");
  return dot >= 0 ? member.slice(dot + 1) : member;
}

export function columnFormat(column: string, formats?: Record<string, ColumnFormat>): ColumnFormat {
  return formats?.[column] ?? "number";
}

export const DEFAULT_DECIMALS = 1;

export function columnDecimals(column: string, decimals?: Record<string, number>): number {
  return decimals?.[column] ?? DEFAULT_DECIMALS;
}

export function isRateFormat(format: ColumnFormat | undefined): boolean {
  return format === "percent" || format === "percentage_point";
}

export function isRateColumn(column: string, formats?: Record<string, ColumnFormat>): boolean {
  return isRateFormat(formats?.[column]);
}

export function isTimeColumn(column: string): boolean {
  return TIME_KEYS.has(memberShortName(column));
}

export function toNumber(value: string | number | null): number | null {
  if (value === null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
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
  if (format === "integer") return Math.round(n).toLocaleString("en-US");
  if (format === "currency") {
    return `¥${n.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}`;
  }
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
  if (from === to) return monthLabel(from);
  if (from.slice(0, 4) === to.slice(0, 4)) {
    return `${Number(from.slice(0, 4))}年${Number(from.slice(5, 7))}—${Number(to.slice(5, 7))}月`;
  }
  return `${monthLabel(from)}—${monthLabel(to)}`;
}

export function observationStatus(period: ObservationPeriod): string {
  if (period.status === "not_observed") return "未观测";
  return period.status === "no_release" ? "未投放" : "已观测";
}

export function observationSummary(period: ObservationPeriod): string {
  const occurrence = period.occurrence;
  const requested =
    period.requested_date ??
    (occurrence ? undefined : period.requested_id) ??
    (period.requested &&
      (period.requested.from === period.requested.to
        ? period.requested.to
        : `${period.requested.from} 至 ${period.requested.to}`));
  const name = occurrence?.title ?? occurrence?.id;
  const details = occurrence
    ? [...new Set([occurrence.id, occurrence.date])].filter((part) => part !== name)
    : [];
  const label =
    occurrence && (details.length ? `期次 ${name}（${details.join("，")}）` : `期次 ${name}`);
  return [requested, observationStatus(period), label].filter(Boolean).join(" · ");
}
