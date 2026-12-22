import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import { resultShape, stageModes, type ViewMode } from "./chart_decision.ts";
import {
  type CompileCrystalChartOptions,
  type CompiledCrystalChart,
  type CompiledCrystalMatrix,
  compileCrystalChart,
  compileCrystalMatrix,
} from "./crystal_chart.ts";

/** How the reader chose to read the rows; none of it asks for another result. */
export interface StageChoices extends CompileCrystalChartOptions {
  mode?: ViewMode;
}

export interface StagePresentation {
  /** Presentations on offer. */
  modes: ViewMode[];
  /** The one selected, by the reader or by default. */
  mode: ViewMode;
  /** What is on screen: a chart without enough readings leaves its place to the table. */
  shown: "empty" | "kpi" | "chart" | "matrix" | "table";
  compiled: CompiledCrystalChart | null;
  matrix: CompiledCrystalMatrix | null;
}

/** The one answer to what a card shows for its payload and the reader's choices. */
export function resolveStagePresentation(
  payload: CrystalBoxPayload,
  choices: StageChoices = {},
): StagePresentation {
  const compiled = compileCrystalChart(payload, choices);
  const matrix = compiled ? null : compileCrystalMatrix(payload, choices.measureKey);
  const { modes: allowed, initial } = stageModes(
    resultShape(payload),
    payload.view_spec.presentation?.default_view,
  );
  const modes = compiled || matrix ? allowed : allowed.filter((mode) => mode !== "chart");
  const wanted = choices.mode ?? initial;
  const mode = modes.includes(wanted) ? wanted : (modes.find((m) => m !== "kpi") ?? "kpi");
  const drawn = compiled ? (compiled.undrawable ? "table" : "chart") : "matrix";
  return {
    modes,
    mode,
    shown: payload.rows.length === 0 ? "empty" : mode === "chart" ? drawn : mode,
    compiled,
    matrix,
  };
}

/** The parts of a result the reader's choices refer to; another structure starts them afresh. */
function structureOf(payload: CrystalBoxPayload): string {
  const keys = (role: "dimension" | "measure") =>
    payload.columns.filter((c) => c.role === role).map((c) => c.key);
  return JSON.stringify([
    keys("dimension"),
    keys("measure"),
    resultShape(payload).clocks > 1,
    payload.comparison?.kind ?? null,
  ]);
}

export interface ScopedChoices extends StageChoices {
  structure: string;
}

/**
 * The reader's choices as they apply to `payload`. The chosen presentation outlives a change of
 * structure, and so does a measure the new result still carries; the rest is about the old rows.
 */
export function scopeChoices(
  payload: CrystalBoxPayload,
  choices: ScopedChoices | null,
): ScopedChoices {
  const structure = structureOf(payload);
  if (choices?.structure === structure) return choices;
  const measureKey = payload.columns.some(
    (c) => c.role === "measure" && c.key === choices?.measureKey,
  )
    ? choices?.measureKey
    : undefined;
  return { structure, mode: choices?.mode, measureKey };
}
