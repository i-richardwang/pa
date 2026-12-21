import type { QuantityKind, QueryComparisonDelta } from "@pa/kernel/protocol";

export type ChartLegendItem = {
  name: string;
  color: string;
  quantity?: QuantityKind;
  values: (number | null)[];
  axis: 0 | 1;
  suppressed?: boolean[];
  baseline?: boolean;
  deltas?: (QueryComparisonDelta | undefined)[];
  deltaOnly?: boolean;
};

export type ChartRecordPoint = { row: number; column: string };
export type ChartModel = {
  categories: string[];
  categoryTitle?: string;
  legend: ChartLegendItem[];
  total?: { value: number; label?: string };
  latest?: { index: number; label: string };
  records?: { points: (ChartRecordPoint | null)[][] };
  censored?: string[];
};

export type ViewChart<Form extends "line" | "bar" = "line" | "bar"> = {
  form: Form;
  plot_inset?: { top?: number; right?: number; left?: number };
  layout?: "rank";
  option: Record<string, unknown>;
  model: ChartModel;
};
export type SeriesDef = Omit<ChartLegendItem, "values" | "color"> & {
  key: string;
  column?: string;
  mark?: "line" | "bar";
  color?: string;
};
export type ChartRow = Record<string, number | null>;
export type ChartSourceRow = { row?: number; series?: Record<string, number> };
