import type { QueryComparisonDelta } from "./card.ts";
import type { KernelCell, OutputColumn, QuantityKind, Scalar } from "./types.ts";
import { periodText } from "./period.ts";

/** What a cell below the anonymity threshold reads as. */
export const HIDDEN_LABEL = "已隐藏";

/** Facts on one line. A closing full-width bracket already holds the space that comes before a dot. */
export const dotted = (facts: readonly unknown[]): string =>
  facts.join(" · ").replaceAll("） · ", "）· ");

export function cellLabel(value: Scalar | undefined): string {
  return value == null || String(value).trim() === "" ? "—" : String(value);
}

// Figures of a rate keep their last digit, so that a column of them lines up by the point.
const ONE_DIGIT = { minimumFractionDigits: 1, maximumFractionDigits: 1 };
const TWO_DIGITS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
// Signs follow the rounded text, so a value that rounds to zero reads "0", never "−0" or "+0".
const number = (signDisplay: "negative" | "exceptZero", options: Intl.NumberFormatOptions) =>
  new Intl.NumberFormat("zh-CN", { ...options, signDisplay });
const FORMATS = {
  negative: {
    decimal: number("negative", { maximumFractionDigits: 2 }),
    percent: number("negative", { style: "percent", ...ONE_DIGIT }),
    tick: number("negative", { style: "percent", maximumFractionDigits: 1 }),
  },
  exceptZero: {
    decimal: number("exceptZero", { maximumFractionDigits: 2 }),
    percent: number("exceptZero", { style: "percent", ...ONE_DIGIT }),
    points: number("exceptZero", ONE_DIGIT),
    finePoints: number("exceptZero", TWO_DIGITS),
  },
};
/** Plain numbers with the decimals a column of them shares. */
const ALIGNED = [0, 1, 2].map((digits) =>
  number("negative", { minimumFractionDigits: digits, maximumFractionDigits: 2 }),
);
const numberText = (format: Intl.NumberFormat, value: number) =>
  Number.isFinite(value) ? format.format(value).replace(/^-/, "−") : "—";

/**
 * Decimals the longest of these figures reads with; the others of a column are filled up to it, so
 * that they line up by the point.
 */
export function sharedDecimals(values: Iterable<Scalar | undefined>): number {
  let digits = 0;
  for (const value of values) {
    if (typeof value !== "number") continue;
    const hundredths = Math.round(Math.abs(value) * 100) % 100;
    digits = Math.max(digits, hundredths % 10 ? 2 : hundredths ? 1 : 0);
  }
  return digits;
}

export function formatMeasureValue(
  value: Scalar | undefined,
  column: Partial<Pick<OutputColumn, "quantity" | "scalar">>,
  /** What `sharedDecimals` found for the column the figure stands in. */
  decimals = 0,
): string {
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value !== "number") return cellLabel(value);
  return numberText(
    column.quantity === "rate" ? FORMATS.negative.percent : ALIGNED[decimals]!,
    value,
  );
}

/**
 * A figure on record in the unit of its column: to the `decimals` it was given to, zeros included,
 * or else to every digit a double is sure of.
 */
export function formatExactValue(
  value: number,
  { quantity }: Partial<Pick<OutputColumn, "quantity">>,
  decimals?: number,
): string {
  const rate = quantity === "rate";
  const digits = decimals === undefined ? undefined : Math.max(decimals - (rate ? 2 : 0), 0);
  const precision =
    digits === undefined
      ? { maximumSignificantDigits: 17 }
      : { minimumFractionDigits: digits, maximumFractionDigits: digits };
  return numberText(number("negative", { ...(rate && { style: "percent" }), ...precision }), value);
}

/** A mark on an axis, which stands alone and goes without trailing zeros. */
export const formatTick = (value: number, column: Partial<Pick<OutputColumn, "quantity">>) =>
  numberText(FORMATS.negative[column.quantity === "rate" ? "tick" : "decimal"], value);

/** A cell of any column as it reads: a clock in words, a hidden value by its name. */
export function cellText(cell: KernelCell | undefined, column: OutputColumn): string {
  if (cell?.suppressed) return HIDDEN_LABEL;
  if (column.role === "clock" && typeof cell?.value === "string") return periodText(cell.value);
  return formatMeasureValue(cell?.value, column);
}

export type Sign = -1 | 0 | 1;

/** Direction of a signed figure as it reads, so one that rounds to zero has none. */
export function signOf(text: string): Sign {
  return text.startsWith("+") ? 1 : text.startsWith("−") ? -1 : 0;
}

/** A difference as it reads. That of a rate is in points alone: a percentage of one misleads. */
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
    change:
      pct_change === null || quantity === "rate" ? null : numberText(signed.percent, pct_change),
  };
}

/** A signed part of a total; the parts of a rate are often hundredths of a point. */
export function formatContribution(value: number, quantity: QuantityKind | undefined) {
  const { decimal, finePoints } = FORMATS.exceptZero;
  const text =
    quantity === "rate" ? `${numberText(finePoints, value * 100)} pp` : numberText(decimal, value);
  return { text, sign: signOf(text) };
}
