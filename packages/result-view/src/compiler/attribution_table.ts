import type {
  AttributionPayload,
  AttributionSlice,
  ExplainedDimension,
  QuantityKind,
  Scalar,
} from "@pa/kernel/protocol";
import { formatContribution, formatMeasureValue, type Sign } from "./format.ts";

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

/** One dimension as a table: the figure its bars draw, then the columns that account for it. */
export interface AttributionTable {
  figure: string;
  /** The figure is a difference, read by its sign. */
  signed: boolean;
  columns: string[];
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

/** A dimension with the figure it ranks by, whose size alone matters. */
export function dimensionLabel(
  { title, signal }: Pick<ExplainedDimension, "title" | "signal">,
  quantity: QuantityKind | undefined,
): string {
  if (!signal) return title;
  return signal.kind === "concentration"
    ? `${title} · 集中度 ${percent(signal.value)}`
    : `${title} · 分异 ${formatContribution(signal.value, quantity).text.replace(/^\+/, "")}`;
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
  const columns: { title: string; cell: (slice: AttributionSlice) => string }[] = [
    ...(change && ratio
      ? [
          { title: "水平效应", cell: (s: AttributionSlice) => part(s.rate_effect) },
          { title: "结构效应", cell: (s: AttributionSlice) => part(s.mix_effect) },
        ]
      : []),
    ...(slices.some((s) => s.share !== null)
      ? [
          {
            title: change ? "占总变化" : "占总量",
            cell: (s: AttributionSlice) => percent(s.share),
          },
        ]
      : []),
    ...(change
      ? [
          {
            title: "对照 → 当前",
            cell: (s: AttributionSlice) => span(value(s.reference), value(s.current)),
          },
        ]
      : ratio
        ? [{ title: "分组数值", cell: (s: AttributionSlice) => value(s.current) }]
        : []),
    ...(ratio
      ? [
          {
            title: "权重",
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
        ? "差值"
        : "贡献"
      : ratio
        ? "拉动幅度"
        : "分组数值",
    signed,
    columns: columns.map((c) => c.title),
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
