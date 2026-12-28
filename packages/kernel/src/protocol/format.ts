import type { QueryComparisonDelta } from "./card.ts";
import type { KernelCell, OutputColumn, Scalar } from "./types.ts";
import type { ValueUnit } from "./schema_primitives.ts";
import { periodText } from "./period.ts";

/** What a cell below the anonymity threshold reads as. */
export const HIDDEN_LABEL = "已隐藏";

type UnitColumn = Pick<OutputColumn, "quantity" | "value_unit">;

/** Old wire payloads predate value_unit. New quotients already carry at least "number". */
export function recordedUnit({ value_unit, quantity }: UnitColumn): ValueUnit | undefined {
  return value_unit ?? (quantity === "rate" ? "percent" : undefined);
}

export function isPercent(column: UnitColumn): boolean {
  return recordedUnit(column) === "percent";
}

export function unitLabel(column: UnitColumn): string {
  const unit = column.value_unit;
  return typeof unit === "object" ? (unit.scale ?? "") + unit.symbol : isPercent(column) ? "%" : "";
}

// Remove only a matching legacy suffix, before inserting context or choosing an export unit.
export function measureName(column: UnitColumn & { title: string }): string {
  const { title, value_unit } = column;
  if (typeof value_unit !== "object") return title;
  for (const label of [unitLabel(column), value_unit.symbol]) {
    const suffix = `（${label}）`;
    if (title.endsWith(suffix)) return title.slice(0, -suffix.length);
  }
  return title;
}

/** Percent signs travel with the figure. Other units appear once above the column. */
export function measureTitle(column: UnitColumn & { title: string }): string {
  return typeof column.value_unit === "object"
    ? `${measureName(column)}（${unitLabel(column)}）`
    : column.title;
}

/** Raw numbers in evidence and exports retain their full precision and base unit. */
export function rawMeasureTitle(column: UnitColumn & { title: string }): string {
  return typeof column.value_unit === "object"
    ? `${measureName(column)}（${column.value_unit.symbol}）`
    : column.title;
}

/** A source predicate compares the unscaled input, even on a card displaying scaled totals. */
export function filterFieldTitle(field: Pick<OutputColumn, "title" | "value_unit">): string {
  if (!field.value_unit) return field.title;
  const raw =
    field.value_unit === "percent" ? `${field.title}（1 代表 100%）` : rawMeasureTitle(field);
  return `明细 · ${raw}`;
}

const SCALES = { 万: 1e4, 亿: 1e8 };

/** How many base units a scaled unit represents. Percentages use Intl's percent style. */
export function unitScale({ value_unit }: UnitColumn): number {
  return typeof value_unit === "object" && value_unit.scale ? SCALES[value_unit.scale] : 1;
}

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
export function sharedDecimals(values: Iterable<Scalar | undefined>, column: UnitColumn): number {
  if (isPercent(column)) return 1;
  const scale = unitScale(column);
  let digits = 0;
  for (const value of values) {
    if (typeof value !== "number") continue;
    const shown = value / scale;
    if (Number.isInteger(shown)) continue;
    const fraction = FORMATS.negative.decimal
      .formatToParts(shown)
      .find((part) => part.type === "fraction");
    if (fraction?.value.length === 2) return 2;
    if (fraction) digits = 1;
  }
  return digits;
}

export function formatMeasureValue(
  value: Scalar | undefined,
  column: UnitColumn,
  /** What `sharedDecimals` found for the column the figure stands in. */
  decimals = 0,
): string {
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value !== "number") return cellLabel(value);
  return numberText(
    isPercent(column) ? FORMATS.negative.percent : ALIGNED[decimals]!,
    value / unitScale(column),
  );
}

/**
 * A figure on record in the unit of its column: to the `decimals` it was given to, zeros included,
 * or else to every digit a double is sure of.
 */
export function formatExactValue(value: number, column: UnitColumn, decimals?: number): string {
  const rate = isPercent(column);
  const digits = decimals === undefined ? undefined : Math.max(decimals - (rate ? 2 : 0), 0);
  const precision =
    digits === undefined
      ? { maximumSignificantDigits: 17 }
      : { minimumFractionDigits: digits, maximumFractionDigits: digits };
  return numberText(number("negative", { ...(rate && { style: "percent" }), ...precision }), value);
}

/** A mark on an axis, which stands alone and goes without trailing zeros. */
export const formatTick = (value: number, column: UnitColumn) =>
  numberText(FORMATS.negative[isPercent(column) ? "tick" : "decimal"], value / unitScale(column));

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

export const formatRelativeChange = (value: number) =>
  numberText(FORMATS.exceptZero.percent, value);

/** Differences of percentages are in points. */
export function formatMeasureDelta(
  column: Pick<QueryComparisonDelta, "diff" | "quantity" | "value_unit" | "pct_change">,
) {
  const { diff, pct_change } = column;
  const signed = FORMATS.exceptZero;
  const percent = isPercent(column);
  const text = percent
    ? `${numberText(signed.points, diff * 100)} 个百分点`
    : numberText(signed.decimal, diff / unitScale(column));
  return {
    diff: text,
    sign: signOf(text),
    change: pct_change === null || percent ? null : formatRelativeChange(pct_change),
  };
}

/** A signed part of a total; the parts of a rate are often hundredths of a point. */
export function formatContribution(value: number, column: UnitColumn) {
  const { decimal, finePoints } = FORMATS.exceptZero;
  const text = isPercent(column)
    ? `${numberText(finePoints, value * 100)} 个百分点`
    : numberText(decimal, value / unitScale(column));
  return { text, sign: signOf(text) };
}
