import {
  canonical,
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
    when: (s) =>
      s.rows === 1 &&
      (s.dimensions === 0 || (s.dimensions === 1 && s.measures === 1 && !s.limited)),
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
const KPI_GRID_ROWS = 12;
type AxisMeasure = Pick<OutputColumn, "quantity" | "value_unit">;

/**
 * Presentations a result can switch between. A multi-row result keeps its switcher whatever its
 * view prefers, and one that `prefersKpi` offers its figures however many rows it has.
 */
export function stageModes(shape: ResultShape, prefersKpi: boolean): ViewMode[] {
  const stage = decideStage(shape);
  if (stage === "empty") return ["kpi"];
  if (stage === "kpi") return shape.dimensions || shape.measures > 1 ? ["kpi", "table"] : ["kpi"];
  return [
    ...(shape.measures > 0 && (prefersKpi || shape.rows <= KPI_GRID_ROWS)
      ? (["kpi"] as const)
      : []),
    ...(stage !== "table" ? (["chart"] as const) : []),
    "table",
  ];
}

/**
 * Whether a drawing of every one of `measures` is what a result opens in unasked. One measure reads
 * best drawn. Several are read across row by row, as in a table, unless they run along time alone
 * in one unit.
 */
export function opensDrawn(stage: Stage, measures: readonly AxisMeasure[]): boolean {
  return measures.length === 1 || (stage === "trend" && unitCount(measures) === 1);
}

export const MAX_TREND_SERIES = 8;
export const DEFAULT_TREND_SERIES = 6;
export const DEFAULT_TOP_CATEGORIES = 15;
export const MAX_GROUPED_BAR_CATEGORIES = 12;
export const MAX_MULTI_MEASURES = 4;
export const MAX_MATRIX_COLUMNS = 24;

/**
 * A single tick formatter serves the whole axis. Within each unit and scale, an unknown quantity
 * can join the first compatible one, but must never connect two incompatible quantities.
 */
function measureUnits(measures: readonly AxisMeasure[]) {
  const shared = new Map<string, QuantityKind>();
  const units = measures.map(({ value_unit: unit, quantity }) => {
    const key = canonical(unit ?? null);
    if (quantity && quantitiesCompatible(undefined, quantity) && !shared.has(key))
      shared.set(key, quantity);
    return key;
  });
  return units.map((key, i) => `${key}:${measures[i]!.quantity ?? shared.get(key)}`);
}

/** Axis of each measure, for at most two units: the first unit takes the primary axis. */
export function assignAxes(measures: readonly AxisMeasure[]): (0 | 1)[] {
  const units = measureUnits(measures);
  return units.map((unit) => (unit === units[0] ? 0 : 1));
}

/** Number of units that cannot share an axis; more than two cannot be drawn together. */
export function unitCount(measures: readonly AxisMeasure[]): number {
  return new Set(measureUnits(measures)).size;
}

/** Whether several measures are drawn together, or one at a time behind a measure picker. */
export function plotsTogether(measures: readonly AxisMeasure[], compared: boolean): boolean {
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

type CategoricalForm = "rank" | "grouped_bars" | "comparison_bars" | "delta_rank";

/** How one dimension at one clock is drawn. */
export function categoricalForm(input: {
  categories: number;
  measures: readonly AxisMeasure[];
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
