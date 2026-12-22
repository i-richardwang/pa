import type { OutputColumn, QuantityKind, QueryComparisonDelta, Scalar } from "@pa/kernel/protocol";

/** What a cell below the anonymity threshold reads as. */
export const HIDDEN_LABEL = "已隐藏";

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
    finePoints: number("exceptZero", { maximumFractionDigits: 2 }),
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

export type Sign = -1 | 0 | 1;

/** Text color of a difference by its direction. */
export const SIGN_TONE: Record<Sign, string> = {
  [-1]: "text-chart-negative",
  0: "text-primary",
  1: "text-chart-positive",
};

/** Direction of a signed figure as it reads, so one that rounds to zero has none. */
export function signOf(text: string): Sign {
  return text.startsWith("+") ? 1 : text.startsWith("−") ? -1 : 0;
}

export function formatMeasureDelta({
  quantity,
  diff,
  pct_change,
}: Pick<QueryComparisonDelta, "diff" | "quantity" | "pct_change">) {
  const signed = FORMATS.exceptZero;
  const text =
    quantity === "rate"
      ? `${numberText(signed.points, diff * 100)} pp`
      : numberText(signed.decimal, diff);
  return {
    diff: text,
    sign: signOf(text),
    change: pct_change === null ? null : numberText(signed.percent, pct_change),
  };
}

/** A signed part of a total; the parts of a rate are often hundredths of a point. */
export function formatContribution(value: number, quantity: QuantityKind | undefined) {
  const { decimal, finePoints } = FORMATS.exceptZero;
  const text =
    quantity === "rate" ? `${numberText(finePoints, value * 100)} pp` : numberText(decimal, value);
  return { text, sign: signOf(text) };
}
