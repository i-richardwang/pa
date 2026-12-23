import {
  type AttributionPayload,
  type AttributionSlice,
  type ExplainedDimension,
  SHARE_LABEL,
  SLICE_LABEL,
} from "./attribution.ts";
import { formatContribution, formatMeasureValue, type Sign } from "./format.ts";
import type { QuantityKind, Scalar } from "./types.ts";

interface AttributionRow {
  key: string;
  label: string;
  status: AttributionSlice["status"];
  /** Length and direction of the bar; `null` where the slice has no such figure. */
  size: number | null;
  figure: string;
  sign: Sign;
  cells: string[];
}

/** `share` and `values` account for the figure; `working` is how it was arrived at. */
export type AttributionColumnRole = "share" | "values" | "working";

/** One dimension as a table: the figure its bars draw, then the columns that account for it. */
export interface AttributionTable {
  figure: string;
  /** The figure is a difference, read by its sign. */
  signed: boolean;
  columns: { title: string; role: AttributionColumnRole }[];
  rows: AttributionRow[];
}

const percent = (value: number | null | undefined) =>
  formatMeasureValue(value, { quantity: "rate" });
const span = (reference: string, current: string) => `${reference} → ${current}`;

/** What is broken down: a value, or two values and the change between them. */
export function attributionHeadline({
  mode,
  measure: { quantity },
  current_total,
  reference_total,
  delta,
}: AttributionPayload): { total: string; change?: { text: string; sign: Sign } } {
  const current = formatMeasureValue(current_total, { quantity });
  return mode === "change" && delta !== undefined
    ? {
        total: span(formatMeasureValue(reference_total, { quantity }), current),
        change: formatContribution(delta, quantity),
      }
    : { total: current };
}

/** Why a dimension stands where it does among the others, by the figure whose size ranks it. */
export function dimensionSignal(
  { signal }: Pick<ExplainedDimension, "signal">,
  quantity: QuantityKind | undefined,
): string | undefined {
  if (!signal) return undefined;
  return signal.kind === "concentration"
    ? `集中度 ${percent(signal.value)}`
    : `分组间差异 ${formatContribution(signal.value, quantity).text.replace(/^\+/, "")}`;
}

export function attributionTable(
  { mode, measure: { quantity } }: Pick<AttributionPayload, "mode" | "measure">,
  { conservation, slices }: ExplainedDimension,
): AttributionTable {
  const change = mode === "change";
  const ratio = conservation === "ratio_bennet";
  const value = (v: Scalar | undefined) => formatMeasureValue(v, { quantity });
  const part = (v: number | undefined) =>
    v === undefined ? "—" : formatContribution(v, quantity).text;
  const columns: {
    title: string;
    role: AttributionColumnRole;
    cell: (slice: AttributionSlice) => string;
  }[] = [
    ...(slices.some((s) => s.share !== null)
      ? [
          {
            title: SHARE_LABEL[mode],
            role: "share" as const,
            cell: (s: AttributionSlice) => percent(s.share),
          },
        ]
      : []),
    ...(change
      ? [
          {
            title: "对照 → 当前",
            role: "values" as const,
            cell: (s: AttributionSlice) => span(value(s.reference), value(s.current)),
          },
        ]
      : ratio
        ? [
            {
              title: SLICE_LABEL.current,
              role: "values" as const,
              cell: (s: AttributionSlice) => value(s.current),
            },
          ]
        : []),
    ...(change && ratio
      ? [
          {
            title: SLICE_LABEL.rate_effect,
            role: "working" as const,
            cell: (s: AttributionSlice) => part(s.rate_effect),
          },
          {
            title: SLICE_LABEL.mix_effect,
            role: "working" as const,
            cell: (s: AttributionSlice) => part(s.mix_effect),
          },
        ]
      : []),
    ...(ratio
      ? [
          {
            title: SLICE_LABEL.weight,
            role: "working" as const,
            cell: (s: AttributionSlice) =>
              change ? span(percent(s.reference_weight), percent(s.weight)) : percent(s.weight),
          },
        ]
      : []),
  ];
  const signed = change || ratio;
  const sizeOf = (s: AttributionSlice): number | null =>
    change ? (s.contribution ?? s.delta ?? null) : (s.deviation ?? s.current);
  return {
    figure: change
      ? conservation === "non_partitioning"
        ? SLICE_LABEL.delta
        : SLICE_LABEL.contribution
      : ratio
        ? SLICE_LABEL.deviation
        : SLICE_LABEL.current,
    signed,
    columns: columns.map(({ title, role }) => ({ title, role })),
    rows: slices.map((slice) => {
      const size = sizeOf(slice);
      const drawn =
        size === null
          ? { text: "—", sign: 0 as const }
          : signed
            ? formatContribution(size, quantity)
            : { text: value(size), sign: Math.sign(size) as Sign };
      return {
        key: JSON.stringify(slice.key),
        label: formatMeasureValue(slice.key, {}),
        status: slice.status,
        size,
        figure: drawn.text,
        sign: drawn.sign,
        cells: columns.map((c) => c.cell(slice)),
      };
    }),
  };
}
