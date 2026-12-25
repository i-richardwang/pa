import {
  canonical,
  type CrystalBoxPayload,
  isMultiClockStructure,
  normalizePresentation,
  openingView,
  type PlotSpec,
  type PresentationCapabilities,
  presentationMeasures,
  type ResolvedPlot,
  resolvePresentation,
  semanticDimensions,
  type ViewPresentation,
} from "@pa/kernel/protocol";
import { columnOrigin, sameOrigin } from "../view_edit.ts";
import type { ViewMode } from "./chart_decision.ts";
import {
  type CompileCrystalChartOptions,
  type CompiledCrystalChart,
  type CompiledCrystalMatrix,
  compileCrystalChart,
  compileCrystalMatrix,
  orderedMeasures,
} from "./crystal_chart.ts";

/** How the reader chose to read the rows; none of it asks for another result. */
export interface StageChoices extends Omit<CompileCrystalChartOptions, "plot"> {
  /** Reader-chosen mode; choosing `"chart"` without `plot` requests the full chart. */
  mode?: ViewMode;
  /** 读者显式选择的绘图声明；切回 table 时保留，再切回 chart 时无损还原。 */
  plot?: PlotSpec;
  focusLost?: boolean;
}

export interface StagePresentation {
  /** Presentations on offer. */
  modes: ViewMode[];
  /** The one selected, by the reader, by the view or by what the result is. */
  mode: ViewMode;
  /** What is on screen: a chart without enough readings leaves its place to the table. */
  shown: "empty" | "kpi" | "chart" | "matrix" | "table";
  /** Plot and mode capabilities reported by `@pa/kernel/protocol`. */
  capabilities: PresentationCapabilities;
  /** Active resolved plot when in chart/matrix mode (including insufficient-data fallback). */
  activePlot?: ResolvedPlot;
  /** Resolved plot that switching to chart mode will render; informs the view switcher icon. */
  previewPlot?: ResolvedPlot;
  compiled: CompiledCrystalChart | null;
  matrix: CompiledCrystalMatrix | null;
  /** The single measure in focus, when the active or retained plot names exactly one measure. */
  focus?: string;
  /** Explicit `PlotSpec` retained across mode switches (`chart -> table -> chart`). */
  retainedPlot?: PlotSpec;
  /** The view or prior choice asks for a plot/measure that is no longer valid for this result. */
  focusLost: boolean;
  /** Chart was requested without a specific plot, and cannot cover all measures. */
  chartUnavailable: boolean;
  /** Diagnostic explanation when falling back to table or when runtime data is insufficient. */
  notice?: string;
  /** What a switch to the drawing chooses: restores retained plot, auto-chart, or first valid default. */
  drawing: Pick<StageChoices, "mode" | "plot">;
  /** The reader's own choice, as a view keeps it; unset while the view or the result decides. */
  chosen?: ViewPresentation;
}

/** Converts a `ResolvedPlot` back to a persistable `PlotSpec` (`"point"` is auto-assigned, never serialized). */
export function plotSpecFromResolved(plot: ResolvedPlot, omitMarks = false): PlotSpec {
  if (plot.kind === "matrix") return { kind: "matrix", measure: plot.measure };
  if (plot.kind === "rank") {
    return plot.value === "delta"
      ? { kind: "rank", measure: plot.measure, value: "delta" }
      : { kind: "rank", measure: plot.measure };
  }
  return {
    kind: "series",
    layers: plot.layers.map((layer) =>
      omitMarks || layer.mark === "point"
        ? { measure: layer.measure }
        : { measure: layer.measure, mark: layer.mark },
    ),
  };
}

function compileForPlot(
  payload: CrystalBoxPayload,
  plot: ResolvedPlot,
  choices: StageChoices,
): { compiled: CompiledCrystalChart | null; matrix: CompiledCrystalMatrix | null } {
  if (plot.kind === "matrix") {
    return { compiled: null, matrix: compileCrystalMatrix(payload, plot.measure) };
  }
  return {
    compiled: compileCrystalChart(payload, {
      plot,
      showAllCategories: choices.showAllCategories,
      selectedSeries: choices.selectedSeries,
    }),
    matrix: null,
  };
}

function presentationOptions(choices: StageChoices) {
  return {
    showAllCategories: choices.showAllCategories,
    selectedSeries: choices.selectedSeries,
  };
}

function hasWindowRecovery(compiled: CompiledCrystalChart | null): boolean {
  return Boolean(
    compiled && (compiled.totalCategories !== undefined || compiled.allSeriesNames !== undefined),
  );
}

function probeDrawing(
  payload: CrystalBoxPayload,
  capabilities: PresentationCapabilities,
  retainedPlot: PlotSpec | undefined,
  choices: StageChoices,
): {
  available: boolean;
  drawing: Pick<StageChoices, "mode" | "plot">;
  previewPlot?: ResolvedPlot;
} {
  const presOpts = presentationOptions(choices);
  if (retainedPlot) {
    const check = resolvePresentation(
      payload,
      { default_view: "chart", plot: retainedPlot },
      presOpts,
    );
    if (check.verdict.status === "ok" && check.verdict.plot) {
      const { compiled, matrix } = compileForPlot(payload, check.verdict.plot, choices);
      if (compiled || matrix)
        return {
          available: true,
          drawing: { mode: "chart", plot: retainedPlot },
          previewPlot: check.verdict.plot,
        };
    } else if (
      check.verdict.status === "insufficient_data" &&
      check.verdict.reason !== "empty" &&
      check.verdict.plot
    ) {
      const resolved = check.verdict.plot;
      const { compiled, matrix } = compileForPlot(payload, resolved, choices);
      if (compiled || matrix || resolved.kind === "matrix") {
        return {
          available: true,
          drawing: { mode: "chart", plot: retainedPlot },
          previewPlot: resolved,
        };
      }
    }
  }

  if (payload.rows.length < 2 || capabilities.kinds.length === 0) {
    return { available: false, drawing: { mode: "chart" } };
  }

  const full = resolvePresentation(payload, { default_view: "chart" }, presOpts);
  if (full.verdict.status === "ok" && full.verdict.mode === "chart" && full.verdict.plot) {
    const { compiled, matrix } = compileForPlot(payload, full.verdict.plot, choices);
    if (compiled || matrix)
      return { available: true, drawing: { mode: "chart" }, previewPlot: full.verdict.plot };
  } else if (
    full.verdict.status === "insufficient_data" &&
    full.verdict.reason !== "empty" &&
    full.verdict.plot
  ) {
    const { compiled } = compileForPlot(payload, full.verdict.plot, choices);
    if (hasWindowRecovery(compiled)) {
      return { available: true, drawing: { mode: "chart" }, previewPlot: full.verdict.plot };
    }
  }

  // Wide/incompatible tables: select primary_measure or first drawable single measure.
  const measures = orderedMeasures(payload, payload.primary_measure);
  if (measures.length === 0) return { available: false, drawing: { mode: "chart" } };

  if (payload.primary_measure) {
    const primary = measures.find((m) => m.key === payload.primary_measure);
    if (primary) {
      const res = resolvePresentation(
        payload,
        { default_view: "chart", measure: primary.key },
        presOpts,
      );
      if (res.verdict.status === "ok" && res.verdict.plot) {
        const { compiled, matrix } = compileForPlot(payload, res.verdict.plot, choices);
        if (compiled || matrix) {
          return {
            available: true,
            drawing: { mode: "chart", plot: plotSpecFromResolved(res.verdict.plot, true) },
            previewPlot: res.verdict.plot,
          };
        }
      } else if (
        res.verdict.status === "insufficient_data" &&
        res.verdict.reason !== "empty" &&
        res.verdict.plot &&
        measures.length > 1
      ) {
        const resolved = res.verdict.plot;
        const { compiled, matrix } = compileForPlot(payload, resolved, choices);
        if (compiled || matrix || resolved.kind === "matrix") {
          return {
            available: true,
            drawing: { mode: "chart", plot: plotSpecFromResolved(resolved, true) },
            previewPlot: resolved,
          };
        }
      }
    }
  }

  for (const measure of measures) {
    const res = resolvePresentation(
      payload,
      { default_view: "chart", measure: measure.key },
      presOpts,
    );
    if (res.verdict.status === "ok" && res.verdict.plot) {
      const { compiled, matrix } = compileForPlot(payload, res.verdict.plot, choices);
      if (compiled || matrix) {
        return {
          available: true,
          drawing: { mode: "chart", plot: plotSpecFromResolved(res.verdict.plot, true) },
          previewPlot: res.verdict.plot,
        };
      }
    }
  }

  return { available: false, drawing: { mode: "chart" } };
}

/**
 * The one answer to what a card shows for its payload and the reader's choices. Delegates policy
 * resolution to `@pa/kernel/protocol`'s `resolvePresentation` and compiles the active plot.
 */
export function resolveStagePresentation(
  payload: CrystalBoxPayload,
  choices: StageChoices = {},
): StagePresentation {
  const saved = payload.view_spec.presentation;
  const readerChose = choices.mode !== undefined || choices.plot !== undefined;
  const chosenMode: ViewMode | undefined = readerChose ? (choices.mode ?? "chart") : undefined;

  const effective: ViewPresentation | undefined = choices.focusLost
    ? { default_view: "table" }
    : readerChose
      ? { default_view: chosenMode, ...(choices.plot && { plot: choices.plot }) }
      : saved;

  const presOpts = presentationOptions(choices);
  const { capabilities, verdict } = resolvePresentation(payload, effective, presOpts);

  const explicitPlotRequested =
    !choices.focusLost && Boolean(effective?.plot || effective?.measure);
  const wantedChart =
    !choices.focusLost &&
    (chosenMode === "chart" || (!readerChose && openingView(saved) === "chart"));

  let retainedPlot: PlotSpec | undefined;
  if (!choices.focusLost) {
    if (choices.plot) {
      const check =
        effective?.default_view === "chart"
          ? { verdict }
          : resolvePresentation(payload, { default_view: "chart", plot: choices.plot }, presOpts);
      if (check.verdict.status !== "invalid") {
        retainedPlot = normalizePresentation({ plot: choices.plot })?.plot;
      }
    } else if (!readerChose) {
      if (saved?.plot) {
        const check =
          openingView(saved) === "chart"
            ? { verdict }
            : resolvePresentation(payload, { default_view: "chart", plot: saved.plot }, presOpts);
        if (check.verdict.status !== "invalid") {
          retainedPlot = normalizePresentation({ plot: saved.plot })?.plot;
        }
      } else if (saved?.measure) {
        const check =
          openingView(saved) === "chart"
            ? { verdict }
            : resolvePresentation(
                payload,
                { default_view: "chart", measure: saved.measure },
                presOpts,
              );
        if (
          (check.verdict.status === "ok" || check.verdict.status === "insufficient_data") &&
          check.verdict.plot
        ) {
          retainedPlot = plotSpecFromResolved(check.verdict.plot, true);
        }
      }
    }
  }

  let compiled: CompiledCrystalChart | null = null;
  let matrix: CompiledCrystalMatrix | null = null;
  let activePlot: ResolvedPlot | undefined;
  let mode: ViewMode = "table";
  let shown: StagePresentation["shown"] = "table";
  let focusLost = Boolean(choices.focusLost);
  let chartUnavailable = false;
  let notice: string | undefined;

  const dims = semanticDimensions(payload.columns, payload.rows);
  const allMeasures = payload.columns.filter((c) => c.role === "measure");
  const isPureKpi =
    payload.rows.length === 1 &&
    (dims.length === 0 ||
      (dims.length === 1 && allMeasures.length === 1 && payload.view_spec.limit === undefined));

  if (verdict.status === "ok") {
    if (verdict.mode === "chart" && verdict.plot) {
      const built = compileForPlot(payload, verdict.plot, choices);
      if (built.compiled || built.matrix) {
        compiled = built.compiled;
        matrix = built.matrix;
        activePlot = verdict.plot;
        mode = "chart";
        shown = compiled ? (compiled.undrawable ? "table" : "chart") : "matrix";
      } else {
        mode = payload.rows.length === 0 ? "kpi" : "table";
        shown = payload.rows.length === 0 ? "empty" : mode;
        focusLost = focusLost || (wantedChart && explicitPlotRequested);
        chartUnavailable = !focusLost && wantedChart;
      }
    } else {
      mode = verdict.mode;
      shown = payload.rows.length === 0 ? "empty" : mode;
      // If the reader narrowed a crowded trend's series picker down to a 1-clock subset while in
      // auto mode, keep chart mode active (falling back to table) so the series picker stays visible.
      if (!readerChose && !saved && verdict.mode === "table" && choices.selectedSeries?.length) {
        const retry = resolvePresentation(payload, { default_view: "chart" }, presOpts);
        if (
          retry.verdict.status === "insufficient_data" &&
          retry.verdict.reason !== "empty" &&
          retry.verdict.plot
        ) {
          const built = compileForPlot(payload, retry.verdict.plot, choices);
          if (built.compiled?.allSeriesNames) {
            compiled = {
              ...built.compiled,
              undrawable:
                built.compiled.undrawable ??
                (retry.verdict.reason === "one_clock" ? "one_clock" : "no_readings"),
            };
            activePlot = retry.verdict.plot;
            mode = "chart";
            shown = "table";
            notice = retry.verdict.message;
          }
        }
      }
    }
  } else if (verdict.status === "insufficient_data") {
    notice = verdict.message;
    if (payload.rows.length === 0) {
      mode = "kpi";
      shown = "empty";
    } else if ((explicitPlotRequested || wantedChart) && verdict.plot) {
      const resolved = verdict.plot;
      const built = compileForPlot(payload, resolved, choices);
      if (
        explicitPlotRequested
          ? Boolean(built.compiled || built.matrix || resolved.kind === "matrix")
          : hasWindowRecovery(built.compiled)
      ) {
        compiled = built.compiled
          ? {
              ...built.compiled,
              undrawable:
                built.compiled.undrawable ??
                (verdict.reason === "one_clock" ? "one_clock" : "no_readings"),
            }
          : null;
        matrix = null;
        activePlot = resolved;
        mode = "chart";
        shown = "table";
      } else {
        mode = "table";
        shown = "table";
        chartUnavailable = true;
      }
    } else {
      mode = "table";
      shown = "table";
      chartUnavailable = wantedChart;
    }
  } else {
    notice = verdict.message;
    focusLost = focusLost || (wantedChart && explicitPlotRequested);
    chartUnavailable = !focusLost && wantedChart;
    mode =
      payload.rows.length === 0
        ? "kpi"
        : isPureKpi && !dims.length && allMeasures.length <= 1
          ? "kpi"
          : "table";
    shown = payload.rows.length === 0 ? "empty" : mode;
  }

  const probed = probeDrawing(payload, capabilities, retainedPlot, choices);
  const canChart = Boolean(compiled || matrix || activePlot || probed.available);

  let modes: ViewMode[];
  if (payload.rows.length === 0) {
    modes = ["kpi"];
  } else if (isPureKpi) {
    modes = [
      "kpi",
      ...(canChart ? (["chart"] as const) : []),
      ...(dims.length > 0 || allMeasures.length > 1 || mode === "table"
        ? (["table"] as const)
        : []),
    ];
  } else {
    const canKpi =
      allMeasures.length > 0 &&
      (openingView(saved) === "kpi" || chosenMode === "kpi" || capabilities.can_kpi);
    modes = [
      ...(canKpi ? (["kpi"] as const) : []),
      ...(canChart ? (["chart"] as const) : []),
      "table",
    ];
  }

  const focusPlot = activePlot ?? retainedPlot;
  const focus =
    focusPlot?.kind === "rank" || focusPlot?.kind === "matrix"
      ? focusPlot.measure
      : focusPlot?.kind === "series" && focusPlot.layers.length === 1
        ? focusPlot.layers[0]!.measure
        : undefined;

  // Saved views replay single-sided, so a comparison-only delta plot is stripped when saving as table/kpi.
  const hasDeltaOnlyPlot = retainedPlot?.kind === "rank" && retainedPlot.value === "delta";
  const saveablePlot = chosenMode !== "chart" && hasDeltaOnlyPlot ? undefined : retainedPlot;
  const initialView = openingView(saved);
  const initialSingleSidedOverride =
    !readerChose &&
    !focusLost &&
    (initialView === "table" || initialView === "kpi") &&
    saved?.plot?.kind === "rank" &&
    saved.plot.value === "delta"
      ? ({ default_view: initialView } satisfies ViewPresentation)
      : undefined;

  const chosen: ViewPresentation | undefined =
    readerChose && !focusLost
      ? (normalizePresentation({
          default_view: chosenMode,
          ...(saveablePlot && { plot: saveablePlot }),
        }) ?? { default_view: chosenMode })
      : initialSingleSidedOverride;

  return {
    modes,
    mode,
    shown,
    capabilities,
    ...(activePlot && { activePlot }),
    ...(probed.previewPlot && { previewPlot: probed.previewPlot }),
    compiled,
    matrix,
    ...(focus && { focus }),
    ...(retainedPlot && { retainedPlot }),
    focusLost,
    chartUnavailable,
    ...(notice && { notice }),
    drawing: probed.drawing,
    ...(chosen && { chosen }),
  };
}

/** Stable through reruns with the same columns, even when their readings change. */
function structureOf(payload: CrystalBoxPayload) {
  const sources = new Map(
    payload.columns
      .filter((c) => c.role === "measure")
      .map(({ key }) => [key, columnOrigin(payload, key)]),
  );
  const rawDimKeys = payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
  const multiClock = isMultiClockStructure(payload);
  const comparisonKind = payload.comparison?.kind;
  return {
    layout: JSON.stringify([rawDimKeys, [...sources], multiClock, comparisonKind]),
    sources,
    multiClock,
    dimCount: rawDimKeys.length,
    comparisonKind,
    preset: canonical(normalizePresentation(payload.view_spec.presentation) ?? null),
    presetMeasures: presentationMeasures(payload.view_spec.presentation),
  };
}

export interface ScopedChoices extends StageChoices {
  structure: ReturnType<typeof structureOf>;
}

/**
 * Re-scopes reader choices after a payload update. Preserves plot layers whose measure columns
 * kept the same metric origin; filters removed layers or flags `focusLost` when all origins change.
 */
export function scopeChoices(
  payload: CrystalBoxPayload,
  choices: ScopedChoices | null,
): ScopedChoices {
  const structure = structureOf(payload);
  if (!choices) return { structure };
  const { structure: prior, mode, plot } = choices;
  if (structure.layout === prior.layout && structure.preset === prior.preset) return choices;

  const originRetained = (key: string) =>
    !prior.sources.has(key) ||
    (structure.sources.has(key) && sameOrigin(prior.sources.get(key), structure.sources.get(key)));

  const comparisonChanged = prior.comparisonKind !== structure.comparisonKind;
  const shapeChanged =
    prior.multiClock !== structure.multiClock || prior.dimCount !== structure.dimCount;

  if (plot) {
    // A comparison-mode toggle without an explicit mode choice resets when comparison kind changes.
    if (comparisonChanged && mode === undefined) {
      return { structure };
    }
    if (plot.kind === "series") {
      const kept = plot.layers.filter((l) => originRetained(l.measure));
      if (kept.length === 0) {
        return {
          structure,
          mode,
          plot: undefined,
          ...((!mode || mode === "chart") && { focusLost: true }),
        };
      }
      // When temporal or grouping shape changes, drop stale explicit marks (e.g. bar/line) or reset
      // if the new shape no longer admits the previous multi-layer layout.
      const layers = shapeChanged ? kept.map(({ measure }) => ({ measure })) : kept;
      const next: PlotSpec =
        !shapeChanged && kept.length === plot.layers.length ? plot : { kind: "series", layers };
      if (shapeChanged) {
        const check = resolvePresentation(payload, { default_view: "chart", plot: next });
        if (check.verdict.status === "invalid") return { structure, mode };
      }
      return { structure, mode, plot: next };
    }
    if (!originRetained(plot.measure)) {
      return {
        structure,
        mode,
        plot: undefined,
        ...((!mode || mode === "chart") && { focusLost: true }),
      };
    }
    if (shapeChanged) {
      // Switching e.g. single-clock rank/matrix -> multi-clock trend keeps the focused measure on series.
      const check = resolvePresentation(payload, { default_view: "chart", plot });
      if (check.verdict.status === "invalid") {
        const migrated: PlotSpec = { kind: "series", layers: [{ measure: plot.measure }] };
        const ok = resolvePresentation(payload, { default_view: "chart", plot: migrated });
        return {
          structure,
          mode,
          ...(ok.verdict.status !== "invalid" && { plot: migrated }),
        };
      }
    }
    if (plot.kind === "rank" && plot.value === "delta" && !payload.comparison?.comparable) {
      return { structure, mode, plot: { kind: "rank", measure: plot.measure } };
    }
    return { structure, mode, plot };
  }

  // No explicit reader plot: check if an inherited saved presentation lost any referenced measure origin.
  if (!mode && structure.preset === prior.preset && prior.presetMeasures.length > 0) {
    if (!prior.presetMeasures.every(originRetained)) {
      return { structure, focusLost: true };
    }
  }

  return { structure, mode };
}
