import {
  type CrystalBoxPayload,
  type OutputColumn,
  type QuantityKind,
  quantitiesCompatible,
} from "@pa/kernel/protocol";
import type { ChartMark } from "../components/ViewModels.ts";

/** Everything the choice of a result's presentation depends on. */
export interface ResultShape {
  rows: number;
  /** Distinct observation points among the rows. */
  clocks: number;
  dimensions: number;
  measures: number;
  numericMeasures: number;
  /** The view keeps only its first N rows. */
  limited: boolean;
}

export type Stage =
  | "empty"
  | "kpi"
  | "trend"
  | "grouped_trend"
  | "categorical"
  | "matrix"
  | "table";

/** The stage decision table: the first matching row decides. */
export const STAGE_RULES: readonly { stage: Stage; when: (shape: ResultShape) => boolean }[] = [
  { stage: "empty", when: (s) => s.rows === 0 },
  { stage: "table", when: (s) => s.measures === 0 },
  {
    stage: "kpi",
    when: (s) => s.rows === 1 && (s.dimensions === 0 || (s.dimensions === 1 && !s.limited)),
  },
  { stage: "table", when: (s) => s.rows === 1 || s.numericMeasures === 0 },
  { stage: "trend", when: (s) => s.clocks > 1 && s.dimensions === 0 },
  { stage: "grouped_trend", when: (s) => s.clocks > 1 && s.dimensions === 1 },
  { stage: "table", when: (s) => s.clocks > 1 },
  { stage: "categorical", when: (s) => s.dimensions === 1 },
  { stage: "matrix", when: (s) => s.dimensions === 2 },
  { stage: "table", when: () => true },
];

export function decideStage(shape: ResultShape): Stage {
  return STAGE_RULES.find((rule) => rule.when(shape))!.stage;
}

export function resultShape(payload: CrystalBoxPayload): ResultShape {
  const clock = payload.columns.find((c) => c.role === "clock");
  const measures = payload.columns.filter((c) => c.role === "measure");
  return {
    rows: payload.rows.length,
    clocks: clock ? new Set(payload.rows.map((row) => row[clock.key]?.value)).size : 1,
    dimensions: payload.columns.filter((c) => c.role === "dimension").length,
    measures: measures.length,
    numericMeasures: measures.filter((c) => c.scalar === "number").length,
    limited: payload.view_spec.limit !== undefined,
  };
}

export type ViewMode = "kpi" | "chart" | "table";
export const KPI_GRID_ROWS = 12;

/**
 * Presentations a result can switch between and the one it opens in. A view's `default_view` only
 * picks the opening one: a multi-row result keeps its switcher.
 */
export function stageModes(
  shape: ResultShape,
  preferred: "auto" | "chart" | "table" | "kpi" | undefined,
): { modes: ViewMode[]; initial: ViewMode } {
  const stage = decideStage(shape);
  if (stage === "empty" || stage === "kpi") return { modes: ["kpi"], initial: "kpi" };
  const chart = stage !== "table";
  const modes: ViewMode[] = [
    ...(shape.measures > 0 && (preferred === "kpi" || shape.rows <= KPI_GRID_ROWS)
      ? (["kpi"] as const)
      : []),
    ...(chart ? (["chart"] as const) : []),
    "table",
  ];
  const wanted = preferred && preferred !== "auto" ? preferred : chart ? "chart" : "table";
  return { modes, initial: modes.includes(wanted) ? wanted : chart ? "chart" : "table" };
}

export const MAX_TREND_SERIES = 8;
export const DEFAULT_TREND_SERIES = 6;
export const DEFAULT_TOP_CATEGORIES = 15;
export const MAX_GROUPED_BAR_CATEGORIES = 12;
export const MAX_MULTI_MEASURES = 4;
export const MAX_MATRIX_COLUMNS = 24;

/** Axis of each measure: the first measure's unit takes the primary axis, any other the secondary. */
export function assignAxes(measures: readonly Pick<OutputColumn, "quantity">[]): (0 | 1)[] {
  return measures.map((m) => (quantitiesCompatible(m.quantity, measures[0]?.quantity) ? 0 : 1));
}

/** Number of units that cannot share an axis; more than two cannot be drawn together. */
export function unitCount(measures: readonly Pick<OutputColumn, "quantity">[]): number {
  const units: (QuantityKind | undefined)[] = [];
  for (const m of measures)
    if (!units.some((unit) => quantitiesCompatible(unit, m.quantity))) units.push(m.quantity);
  return units.length;
}

/** Whether several measures are drawn together, or one at a time behind a measure picker. */
export function plotsTogether(
  measures: readonly Pick<OutputColumn, "quantity">[],
  compared: boolean,
): boolean {
  return (
    !compared &&
    measures.length > 1 &&
    measures.length <= MAX_MULTI_MEASURES &&
    unitCount(measures) <= 2
  );
}

/**
 * The mark decision table. Over time a flow accumulates per period and reads as bars while levels
 * and ratios read as lines; across categories the primary axis carries bars and a second unit sits
 * on them as points.
 */
export function seriesMark(
  scope: "trend" | "categorical",
  quantity: QuantityKind | undefined,
  axis: 0 | 1,
): ChartMark {
  if (scope === "trend") return quantity === "flow" ? "bar" : "line";
  return axis === 0 ? "bar" : "point";
}

export type CategoricalForm = "rank" | "grouped_bars" | "comparison_bars" | "delta_rank";

/** How one dimension at one clock is drawn. */
export function categoricalForm(input: {
  categories: number;
  measures: readonly Pick<OutputColumn, "quantity">[];
  compared: boolean;
  /** The reader's own choice between paired bars and differences. */
  deltaOnly?: boolean;
}): CategoricalForm {
  if (input.compared)
    return (input.deltaOnly ?? input.categories > MAX_GROUPED_BAR_CATEGORIES)
      ? "delta_rank"
      : "comparison_bars";
  return plotsTogether(input.measures, false) && input.categories <= MAX_GROUPED_BAR_CATEGORIES
    ? "grouped_bars"
    : "rank";
}
