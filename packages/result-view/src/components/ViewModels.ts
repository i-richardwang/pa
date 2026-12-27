import type { OutputColumn, QuantityKind, QueryComparisonDelta, Scalar } from "@pa/kernel/protocol";

export type ChartMark = "line" | "bar" | "point";

export type ChartSeries = Pick<OutputColumn, "quantity" | "value_unit"> & {
  name: string;
  color: string;
  values: (number | null)[];
  axis: 0 | 1;
  mark: ChartMark;
  /** Key of the measure the series stands for, where the series are measures and not groups. */
  measure?: string;
  /** Cells hidden by the anonymity threshold: drawn as protected, never as missing. */
  suppressed?: boolean[];
  /** Series on either side may have different observation windows. */
  censored?: string[];
  /** Set on a comparison reference series: the index of the current series it mirrors. */
  pair?: number;
  deltas?: (QueryComparisonDelta | undefined)[];
  /** The values are differences against the reference, not readings. */
  deltaOnly?: boolean;
};

/**
 * One position on a category axis. Hidden groups all read alike, so a position is told apart by
 * `key`, never by its label.
 */
export type ChartCategory = {
  key: string;
  label: string;
  /** The value behind the label; `null` for a group without one and for a hidden group. */
  raw: Scalar;
  suppressed?: boolean;
};

/** One value axis: its caption carries the unit, and a color only when one series owns it. */
export type ChartAxis = { title: string; quantity?: QuantityKind; color?: string };

export type ChartRecordPoint = { row: number; column: string };

/** A chart as data: what is drawn, with no trace of the library that draws it. */
export type ChartModel = {
  form: "line" | "bar" | "combo";
  layout: "cartesian" | "rank";
  /** The categories are clock points in their order. */
  temporal?: boolean;
  /** The series are groups without an order of their own, so they are listed by their latest value. */
  ranked?: boolean;
  categories: ChartCategory[];
  categoryTitle?: string;
  /** Current series first, then the comparison reference of each that has one. */
  series: ChartSeries[];
  axes: ChartAxis[];
  comparison?: { current: string; reference: string };
  /** `sum` is an additive measure over every group; `benchmark` is a level groups are read against. */
  total?: { value: number; label: string; kind: "sum" | "benchmark" };
  latest?: { index: number; label: string };
  records?: {
    /** Coordinates eligible for real-name record drilldown (`null` for delta-only rows). */
    points: (ChartRecordPoint | null)[][];
  };
  /** Clock labels whose observation window is incomplete for every series on both sides. */
  censored?: string[];
};
