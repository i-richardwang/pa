import type { OutputColumn, QueryComparisonDelta, Scalar } from "@pa/kernel/protocol";

export function cellLabel(value: Scalar | undefined): string {
  return value == null || String(value).trim() === "" ? "—" : String(value);
}

// Signs follow the rounded text, so a value that rounds to zero reads "0", never "−0" or "+0".
const number = (signDisplay: "negative" | "exceptZero", options: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat("zh-CN", { ...options, signDisplay });
const FORMATS = {
  negative: {
    decimal: number("negative", { maximumFractionDigits: 2 }),
    percent: number("negative", { style: "percent", maximumFractionDigits: 1 }),
  },
  exceptZero: {
    decimal: number("exceptZero", { maximumFractionDigits: 2 }),
    percent: number("exceptZero", { style: "percent", maximumFractionDigits: 1 }),
    points: number("exceptZero", { maximumFractionDigits: 1 }),
  },
};
const numberText = (format: Intl.NumberFormat, value: number) =>
  Number.isFinite(value) ? format.format(value).replace(/^-/, "−") : "—";

export function formatMeasureValue(
  value: Scalar | undefined,
  column: Partial<Pick<OutputColumn, "quantity" | "scalar">>,
): string {
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value !== "number") return cellLabel(value);
  return numberText(FORMATS.negative[column.quantity === "rate" ? "percent" : "decimal"], value);
}

export function formatMeasureDelta({
  quantity,
  diff,
  pct_change,
}: Pick<QueryComparisonDelta, "diff" | "quantity" | "pct_change">) {
  const signed = FORMATS.exceptZero;
  return {
    diff:
      quantity === "rate"
        ? `${numberText(signed.points, diff * 100)} pp`
        : numberText(signed.decimal, diff),
    change: pct_change === null ? null : numberText(signed.percent, pct_change),
  };
}
