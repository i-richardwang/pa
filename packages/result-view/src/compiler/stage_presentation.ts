import { type CrystalBoxPayload, openingView, type ViewPresentation } from "@pa/kernel/protocol";
import { columnOrigin, sameOrigin } from "../view_edit.ts";
import {
  decideStage,
  opensDrawn,
  resultShape,
  stageModes,
  type ViewMode,
} from "./chart_decision.ts";
import {
  type CompileCrystalChartOptions,
  type CompiledCrystalChart,
  type CompiledCrystalMatrix,
  compileCrystalChart,
  compileCrystalMatrix,
} from "./crystal_chart.ts";

/** How the reader chose to read the rows; none of it asks for another result. */
export interface StageChoices extends CompileCrystalChartOptions {
  /** A reader choosing chart without a measure asks for all, overriding the view's focus. */
  mode?: ViewMode;
  focusLost?: boolean;
}

export interface StagePresentation {
  /** Presentations on offer. */
  modes: ViewMode[];
  /** The one selected, by the reader, by the view or by what the result is. */
  mode: ViewMode;
  /** What is on screen: a chart without enough readings leaves its place to the table. */
  shown: "empty" | "kpi" | "chart" | "matrix" | "table";
  compiled: CompiledCrystalChart | null;
  matrix: CompiledCrystalMatrix | null;
  /** The one measure the reader or the view asked to see drawn. */
  focus?: string;
  /** The view asks to see a measure drawn that this result does not have or cannot draw. */
  focusLost: boolean;
  chartUnavailable: boolean;
  /** What a switch to the drawing chooses: where it cannot show every measure, the one it names. */
  drawing: Pick<StageChoices, "mode" | "measureKey">;
  /** The reader's own choice, as a view keeps it; unset while the view or the result decides. */
  chosen?: ViewPresentation;
}

/**
 * The one answer to what a card shows for its payload and the reader's choices. The reader decides
 * first, then the view, then what the result is. A drawing leaves out a measure only where one of
 * the first two names the measure it is about; otherwise the table shows them all.
 */
export function resolveStagePresentation(
  payload: CrystalBoxPayload,
  choices: StageChoices = {},
): StagePresentation {
  const shape = resultShape(payload);
  const measures = payload.columns.filter((c) => c.role === "measure");
  const { presentation } = payload.view_spec;
  const named = choices.focusLost
    ? undefined
    : (choices.measureKey ?? (choices.mode ? undefined : presentation?.measure));
  const focused = measures.find((c) => c.key === named && c.scalar === "number");
  const focus = focused?.key;
  const compiled = compileCrystalChart(payload, { ...choices, measureKey: focus });
  const matrix = compiled ? null : compileCrystalMatrix(payload, focus);

  const asked = focused ? [focused] : measures;
  const subject = compiled ? compiled.activeMeasureKey : matrix?.activeMeasure.key;
  const drawn = compiled ? compiled.drawn : [subject];
  const complete = asked.every((c) => drawn.includes(c.key));
  const chosen = choices.mode ?? (choices.measureKey ? "chart" : undefined);
  const wanted = chosen ?? openingView(presentation);
  const focusLost = choices.focusLost || (wanted === "chart" && !!named && !focus);

  const modes = stageModes(shape, openingView(presentation) === "kpi").filter(
    (mode) => mode !== "chart" || compiled || matrix,
  );
  const opens = (mode: ViewMode) => modes.includes(mode) && (mode !== "chart" || complete);
  const stage = decideStage(shape);
  const automatic: ViewMode =
    stage === "kpi" ? "kpi" : opensDrawn(stage, asked) && opens("chart") ? "chart" : "table";
  const mode =
    focusLost && modes.includes("table")
      ? "table"
      : ([wanted, automatic].find((m) => m && opens(m)) ?? "kpi");

  const picture = compiled ? (compiled.undrawable ? "table" : "chart") : "matrix";
  return {
    modes,
    mode,
    shown: payload.rows.length === 0 ? "empty" : mode === "chart" ? picture : mode,
    compiled,
    matrix,
    ...(focus && { focus }),
    focusLost,
    chartUnavailable: !focusLost && wanted === "chart" && mode === "table",
    drawing: { mode: "chart", ...((focus || !complete) && { measureKey: subject }) },
    ...(chosen &&
      !focusLost && {
        chosen: { default_view: chosen, ...(focus && { measure: focus }) },
      }),
  };
}

/** Stable through reruns with the same columns, even when their readings change. */
function structureOf(payload: CrystalBoxPayload) {
  const sources = new Map(
    payload.columns
      .filter((c) => c.role === "measure")
      .map(({ key }) => [key, columnOrigin(payload, key)]),
  );
  return {
    layout: JSON.stringify([
      payload.columns.filter((c) => c.role === "dimension").map((c) => c.key),
      [...sources],
      resultShape(payload).clocks > 1,
      payload.comparison?.kind,
    ]),
    sources,
    preset: payload.view_spec.presentation?.measure,
  };
}

export interface ScopedChoices extends StageChoices {
  structure: ReturnType<typeof structureOf>;
}

/** A column key can be reused for a different metric after an edit. */
export function scopeChoices(
  payload: CrystalBoxPayload,
  choices: ScopedChoices | null,
): ScopedChoices {
  const structure = structureOf(payload);
  if (!choices) return { structure };
  const { structure: prior, mode, measureKey } = choices;
  if (structure.layout === prior.layout && structure.preset === prior.preset) return choices;
  const key = measureKey ?? (!mode ? prior.preset : undefined);
  const retained =
    !key ||
    !prior.sources.has(key) ||
    (structure.sources.has(key) && sameOrigin(prior.sources.get(key), structure.sources.get(key)));
  return {
    structure,
    mode,
    measureKey: retained ? measureKey : undefined,
    ...(!retained && (!mode || mode === "chart") && { focusLost: true }),
  };
}
