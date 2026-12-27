import {
  analyzeResult,
  canonical,
  type ChartForm,
  chartFormOf,
  createPresentationContext,
  type CrystalBoxPayload,
  defaultSeriesMark,
  hasWindowRecovery,
  type InsufficientDataReason,
  MAX_GROUPED_BAR_CATEGORIES,
  measureAxisCompatible,
  normalizePresentation,
  openingView,
  orderedMeasureCandidates,
  type OutputColumn,
  own,
  type PlotLayer,
  type PlotSpec,
  plotSpecFromResolved,
  plotsTogether,
  type PresentationCapabilities,
  type PresentationContext,
  type PresentationMode,
  type PresentationVerdict,
  presentationMeasures,
  profileForTargetClock,
  type ProjectedPlot,
  type QueryComparisonDelta,
  recommendPlotForMeasures,
  type ResolvedPlot,
  type ResultProfile,
  type ResultStageKind,
  type SeriesMark,
  validateBareChart,
  validatePlot,
  type ViewPresentation,
} from "@pa/kernel/protocol";
import type {
  CurrentPlot,
  NonEmptySaveOptions,
  SaveOption,
  SavePlan,
  SaveRequest,
  SaveSource,
  SaveTarget,
} from "../card_host.ts";
import { columnOrigin, sameOrigin } from "../view_edit.ts";
import {
  type CompiledCrystalChart,
  type CompiledCrystalMatrix,
  compileResolvedChart,
  compileResolvedMatrix,
} from "./crystal_chart.ts";

export {
  type ChartForm,
  chartFormOf,
  type CurrentPlot,
  defaultSeriesMark,
  type NonEmptySaveOptions,
  type SaveOption,
  type SavePlan,
  type SaveRequest,
  type SaveSource,
  type SaveTarget,
};

// ============================================================================
// 1. Reading Memory (Algebraic Sum Types + Single Layer Basket Algebra)
// ============================================================================

export type NonEmptyLayers = readonly [PlotLayer, ...PlotLayer[]];
export type ComparisonOverlay = "paired" | "delta";
export type ExplicitChartForm = "series" | "rank" | "matrix";

export interface ViewportState {
  readonly showAllCategories?: boolean;
  readonly selectedSeries?: readonly string[];
}

/**
 * Validated measure basket: 1..MAX_MULTI_MEASURES unique compatible numeric measures in reader order.
 * Original per-layer explicit `mark` is kept strictly separate from temporary `uniformMark`.
 */
export interface Basket {
  readonly layers: NonEmptyLayers;
  readonly focus: string;
  readonly uniformMark?: SeriesMark;
}

/**
 * Single focus owner by construction:
 * - `baseline`: follows saved `plot` / automatic recommendation.
 * - `chart_fallback`: temporary chart-entry fallback when a saved bare `chart` or broken `plot`
 *   cannot currently render; automatically yields back to bare `chart` once full readability returns.
 * - `comparison`: explicit comparison overlay without a measure basket (owns `measure`).
 * - `selection`: explicit measure basket (`basket.focus` is the sole focus owner).
 */
export type ChartMemory =
  | { readonly kind: "baseline" }
  | { readonly kind: "chart_fallback" }
  | { readonly kind: "comparison"; readonly measure: string; readonly overlay: ComparisonOverlay }
  | {
      readonly kind: "selection";
      readonly basket: Basket;
      readonly form?: ExplicitChartForm;
      readonly overlay?: ComparisonOverlay;
    };

/**
 * Three-phase reading session:
 * - `follow`: untouched reader following saved presentation / automatic recommendation.
 * - `focus_lost`: focused measure disappeared or changed origin; sticky across recomputations until
 *   the reader explicitly takes a stage action.
 * - `override`: explicit mode + orthogonal chart memory.
 */
export type ReadingSession = Readonly<{ viewport: ViewportState }> &
  (
    | { readonly phase: "follow" }
    | { readonly phase: "focus_lost" }
    | {
        readonly phase: "override";
        readonly mode: PresentationMode;
        readonly chart: ChartMemory;
      }
  );

export interface MeasureSignature {
  readonly origin: ReturnType<typeof columnOrigin>;
  readonly scalar: OutputColumn["scalar"];
  readonly quantity: OutputColumn["quantity"];
  readonly valueUnit: string;
}

/** Purely structural payload identity (zero runtime row/comparability contamination). */
export interface PayloadContext {
  readonly dims: readonly string[];
  readonly measures: ReadonlyMap<string, MeasureSignature>;
  readonly multiClock: boolean;
  readonly dimCount: number;
  readonly comparisonKind?: string;
  readonly comparisonReferenceMetricsKey: string;
  readonly deltaCapable: boolean;
  readonly pairedKeys: readonly string[];
  readonly pairSignatures: readonly string[];
  readonly singleMeasureOnly: boolean;
  readonly presetKey: string;
  readonly presetOpening: PresentationMode | undefined;
  readonly presetMeasures: readonly string[];
}

export type ScopedReadingSession = ReadingSession & { readonly context: PayloadContext };

export type StageAction =
  | { type: "switch_mode"; mode: PresentationMode }
  | { type: "set_form"; form: ChartForm }
  | { type: "toggle_measure"; key: string }
  | { type: "select_measure"; key: string }
  | { type: "set_layer_mark"; key: string; mark: SeriesMark }
  | { type: "select_all_measures" }
  | { type: "toggle_delta" }
  | { type: "plot_columns"; keys: string[] }
  | { type: "set_show_all_categories"; showAll: boolean }
  | { type: "set_selected_series"; selectedSeries: string[] | undefined };

export interface DeltaToggle {
  active: boolean;
  label: string;
}

export type MeasureControl =
  | { kind: "none" }
  | { kind: "label"; column: OutputColumn }
  | {
      kind: "chart_measure";
      selection: "single";
      options: readonly OutputColumn[];
      column: OutputColumn;
    }
  | {
      kind: "chart_measure";
      selection: "editor";
      options: readonly OutputColumn[];
      column?: OutputColumn;
      activePlot: ResolvedPlot;
      rememberedSelection: readonly PlotLayer[] | null;
      together: boolean;
      canEditMarks: boolean;
    }
  | { kind: "create_plot"; options: readonly OutputColumn[]; selection: "single" | "multiple" };

export interface StagePresentation {
  modes: PresentationMode[];
  mode: PresentationMode;
  shown: "empty" | "kpi" | "chart" | "matrix" | "table";
  stageKind: ResultStageKind;
  capabilities: PresentationCapabilities;
  measureControl: MeasureControl;
  activePlot?: ResolvedPlot;
  activeForm?: ChartForm;
  previewPlot?: ResolvedPlot;
  previewForm?: ChartForm;
  availableForms: ChartForm[];
  compiled: CompiledCrystalChart | null;
  matrix: CompiledCrystalMatrix | null;
  focus?: string;
  /** Present when the current comparison chart can enter or exit delta view. */
  deltaToggle?: DeltaToggle;
  /** True when the current delta ranking came from the >12-category automatic recommendation. */
  autoDelta: boolean;
  focusLost: boolean;
  chartUnavailable: boolean;
  notice?: string;
  /** Single immutable save source consumed lazily by Save View / Pin to Board dialogs. */
  saveSource: SaveSource;
}

export interface ActionPlan {
  allowed: boolean;
  session: ReadingSession;
  reason?: string;
  notice?: string;
}

type StageContext = PresentationContext<CrystalBoxPayload, QueryComparisonDelta>;
type PlotOrigin = "intent" | "saved" | "auto";

const CHART_FORMS_ORDER: readonly ChartForm[] = ["rank", "bar", "line", "combo", "matrix"];

export function emptySession(viewport: ViewportState = {}): ReadingSession {
  return { phase: "follow", viewport };
}

const isNumeric = (p: ResultProfile, key: string | null | undefined): key is string => {
  const col = key ? own(p.colByKey, key) : undefined;
  return col?.role === "measure" && col.scalar === "number";
};

const layerOf = (measure: string, mark?: SeriesMark): PlotLayer =>
  mark ? { measure, mark } : { measure };

/** Reads the effective explicit mark for `key` on a basket without mutating stored layer marks. */
export function markOf(
  basket: Pick<Basket, "layers" | "uniformMark">,
  key: string,
): SeriesMark | undefined {
  return basket.uniformMark ?? basket.layers.find((l) => l.measure === key)?.mark;
}

function makeBasket(
  layers: NonEmptyLayers,
  focus: string,
  uniformMark?: SeriesMark,
  primary?: string,
): Basket {
  if (layers.length === 1 && uniformMark) {
    const sole = layers[0];
    return { layers: [layerOf(sole.measure, uniformMark)], focus: sole.measure };
  }
  const clampedFocus = layers.some((l) => l.measure === focus)
    ? focus
    : primary && layers.some((l) => l.measure === primary)
      ? primary
      : layers[0].measure;
  return {
    layers,
    focus: clampedFocus,
    ...(layers.length > 1 && uniformMark && { uniformMark }),
  };
}

function sameStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameBasket(a: Basket, b: Basket): boolean {
  if (a === b) return true;
  if (
    a.focus !== b.focus ||
    a.uniformMark !== b.uniformMark ||
    a.layers.length !== b.layers.length
  ) {
    return false;
  }
  for (let i = 0; i < a.layers.length; i++) {
    if (a.layers[i]!.measure !== b.layers[i]!.measure || a.layers[i]!.mark !== b.layers[i]!.mark) {
      return false;
    }
  }
  return true;
}

function sameChartMemory(a: ChartMemory, b: ChartMemory): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  if (a.kind === "baseline" || a.kind === "chart_fallback") return true;
  if (a.kind === "comparison" && b.kind === "comparison") {
    return a.measure === b.measure && a.overlay === b.overlay;
  }
  if (a.kind === "selection" && b.kind === "selection") {
    return a.form === b.form && a.overlay === b.overlay && sameBasket(a.basket, b.basket);
  }
  return false;
}

function sameViewport(a: ViewportState, b: ViewportState): boolean {
  return (
    a.showAllCategories === b.showAllCategories &&
    sameStringList(a.selectedSeries, b.selectedSeries)
  );
}

function sameSession(a: ReadingSession, b: ReadingSession): boolean {
  if (a === b) return true;
  if (a.phase !== b.phase || !sameViewport(a.viewport, b.viewport)) return false;
  if (a.phase === "override" && b.phase === "override") {
    return a.mode === b.mode && sameChartMemory(a.chart, b.chart);
  }
  return true;
}

function parsePlotSpec(
  spec: PlotSpec,
  p: ResultProfile,
  primary: string | undefined,
  preserveForm: boolean,
): { basket: Basket; form?: ExplicitChartForm; overlay?: ComparisonOverlay } | null {
  if (spec.kind === "rank") {
    if (!isNumeric(p, spec.measure)) return null;
    return spec.value === "delta"
      ? {
          basket: makeBasket([layerOf(spec.measure)], spec.measure, undefined, primary),
          ...(preserveForm && { overlay: "delta" as const }),
        }
      : {
          basket: makeBasket([layerOf(spec.measure)], spec.measure, undefined, primary),
          ...(preserveForm && { form: "rank" as const }),
        };
  }
  if (spec.kind === "matrix") {
    if (!isNumeric(p, spec.measure)) return null;
    return {
      basket: makeBasket([layerOf(spec.measure)], spec.measure, undefined, primary),
      ...(preserveForm && { form: "matrix" as const }),
    };
  }
  const seen = new Set<string>();
  const valid: PlotLayer[] = [];
  const cols: OutputColumn[] = [];
  for (const l of spec.layers) {
    if (seen.has(l.measure)) continue;
    const col = own(p.colByKey, l.measure);
    if (col?.role !== "measure" || col.scalar !== "number") continue;
    if (cols.length > 0 && !measureAxisCompatible(cols, col)) return null;
    seen.add(l.measure);
    valid.push(layerOf(l.measure, l.mark));
    cols.push(col);
  }
  if (valid.length === 0) return null;
  const layers = valid as [PlotLayer, ...PlotLayer[]];
  const focus = primary && layers.some((l) => l.measure === primary) ? primary : layers[0].measure;
  return {
    basket: makeBasket(layers, focus, undefined, primary),
    ...(preserveForm && { form: "series" as const }),
  };
}

/**
 * Single canonical layer basket algebra (never accepts or creates chart `form`):
 * - Always preserves relative order and original per-layer marks of existing basket members.
 * - Keeps `uniformMark` unbaked when returning a subset of existing basket members, and only
 *   materializes it onto old members when adding brand-new measures so new measures take default marks.
 */
type BasketChange =
  | { readonly kind: "focus"; readonly key: string }
  | { readonly kind: "pair_from_focus"; readonly withKey: string }
  | { readonly kind: "toggle_series"; readonly key: string }
  | { readonly kind: "all" };

function changeBasket(
  p: ResultProfile,
  base: Basket,
  change: BasketChange,
  primary?: string,
): { ok: true; basket: Basket } | { ok: false; reason: string } {
  const existingKeys = new Set(base.layers.map((l) => l.measure));

  switch (change.kind) {
    case "focus": {
      if (!isNumeric(p, change.key)) return { ok: false, reason: "指标不可绘制" };
      if (existingKeys.has(change.key)) {
        return { ok: true, basket: makeBasket(base.layers, change.key, base.uniformMark, primary) };
      }
      return {
        ok: true,
        basket: makeBasket([layerOf(change.key)], change.key, undefined, primary),
      };
    }

    case "pair_from_focus": {
      const [a, b] = [own(p.colByKey, base.focus), own(p.colByKey, change.withKey)];
      if (!a || !b || !measureAxisCompatible([a], b)) {
        return { ok: false, reason: "所选指标量纲不兼容或超出同图上限" };
      }
      if (existingKeys.has(change.withKey)) {
        // Restoring an already-remembered pair preserves original relative order, marks, and unbaked uniformMark.
        const pairLayers = base.layers.filter(
          (l) => l.measure === base.focus || l.measure === change.withKey,
        ) as [PlotLayer, ...PlotLayer[]];
        return {
          ok: true,
          basket: makeBasket(pairLayers, base.focus, base.uniformMark, primary),
        };
      }
      // Brand-new measure: materialize focus's effective mark and give the new measure default mark.
      const layers: NonEmptyLayers = [
        layerOf(base.focus, markOf(base, base.focus)),
        layerOf(change.withKey),
      ];
      return { ok: true, basket: makeBasket(layers, base.focus, undefined, primary) };
    }

    case "toggle_series": {
      if (existingKeys.has(change.key)) {
        if (base.layers.length <= 1) return { ok: false, reason: "至少保留一项指标" };
        const remaining = base.layers.filter((l) => l.measure !== change.key) as [
          PlotLayer,
          ...PlotLayer[],
        ];
        return {
          ok: true,
          basket: makeBasket(remaining, base.focus, base.uniformMark, primary),
        };
      }
      const cols = base.layers
        .map((l) => own(p.colByKey, l.measure))
        .filter((c): c is OutputColumn => Boolean(c));
      const candidate = own(p.colByKey, change.key);
      if (!candidate || !measureAxisCompatible(cols, candidate)) {
        return { ok: false, reason: "所选指标量纲不兼容或超出同图上限" };
      }
      const [firstLayer, ...restLayers] = base.layers;
      const nextLayers: NonEmptyLayers = [
        layerOf(firstLayer.measure, markOf(base, firstLayer.measure)),
        ...restLayers.map((l) => layerOf(l.measure, markOf(base, l.measure))),
        layerOf(change.key),
      ];
      return { ok: true, basket: makeBasket(nextLayers, base.focus, undefined, primary) };
    }

    case "all": {
      const hasNewMeasure = p.numericMeasures.some((m) => !existingKeys.has(m.key));
      // Preserve explicit multi-layer axis ordering when expanding from 2+ layers; single layer uses column order.
      const orderedKeys: string[] = [];
      const seen = new Set<string>();
      if (base.layers.length > 1) {
        for (const l of base.layers) {
          if (isNumeric(p, l.measure) && !seen.has(l.measure)) {
            seen.add(l.measure);
            orderedKeys.push(l.measure);
          }
        }
      }
      for (const m of p.numericMeasures) {
        if (!seen.has(m.key)) {
          seen.add(m.key);
          orderedKeys.push(m.key);
        }
      }
      if (orderedKeys.length === 0) return { ok: false, reason: "没有可绘指标" };
      const layers = orderedKeys.map((key) => {
        if (!existingKeys.has(key)) return layerOf(key);
        return layerOf(
          key,
          hasNewMeasure ? markOf(base, key) : base.layers.find((l) => l.measure === key)?.mark,
        );
      }) as [PlotLayer, ...PlotLayer[]];
      const validated = validatePlot(p, { kind: "series", layers });
      if (!validated.ok) return { ok: false, reason: validated.message };
      const nextUniform = hasNewMeasure ? undefined : base.uniformMark;
      return {
        ok: true,
        basket: makeBasket(layers, base.focus, nextUniform, primary),
      };
    }
  }
}

// ============================================================================
// 2. Single Authoritative Interpreter (`interpret(ctx, session)`)
// ============================================================================

type ChartEvaluation =
  | {
      readonly kind: "valid";
      readonly spec: PlotSpec;
      readonly plot: ResolvedPlot;
      readonly projection: ProjectedPlot;
      readonly availability: "drawable" | InsufficientDataReason;
      readonly notice?: string;
    }
  | {
      readonly kind: "invalid";
      readonly reason: "focus_lost" | "form_incompatible";
      readonly notice?: string;
    };

interface ReadingDecision {
  readonly mode: PresentationMode;
  readonly shown: StagePresentation["shown"];
  readonly chart?: ChartEvaluation;
  readonly origin: PlotOrigin;
  /** True when `chart` is valid and usable as an active chart on stage (drawable or kept undrawable). */
  readonly chartActive: boolean;
  readonly focusLost: boolean;
  readonly chartUnavailable: boolean;
  readonly notice?: string;
  readonly autoDelta: boolean;
  readonly deltaToggle?: DeltaToggle;
  readonly rememberedLayers: readonly PlotLayer[] | null;
  readonly saveSource: SaveSource;
}

const invalidFallbackMode = (p: ResultProfile): PresentationMode =>
  p.rowCount === 0 || (p.isPureKpi && p.dimensions.length === 0 && p.allMeasures.length <= 1)
    ? "kpi"
    : "table";

function canDrawAllNumericMeasures(payload: CrystalBoxPayload, p: ResultProfile): boolean {
  if (!p.hasReadableFigure || p.singleMeasureOnly || !p.supportsSeries) return false;
  if (p.numericMeasures.length <= 1 || p.numericMeasures.length !== p.allMeasures.length)
    return false;
  if (!plotsTogether(p.numericMeasures, p.deltaCapable)) return false;
  if (!p.isMultiClock && p.rowCount > MAX_GROUPED_BAR_CATEGORIES) return false;
  return p.numericMeasures.every((m) =>
    payload.rows.some((row) => {
      const cell = row[m.key];
      return (
        cell && !cell.suppressed && typeof cell.value === "number" && Number.isFinite(cell.value)
      );
    }),
  );
}

/** Projects a selection memory (`basket`, `form`, `overlay`) into a single `PlotSpec` on `profile`. */
function projectSelectionSpec(
  basket: Basket,
  form: ExplicitChartForm | undefined,
  overlay: ComparisonOverlay | undefined,
  p: ResultProfile,
): PlotSpec | null {
  if (!isNumeric(p, basket.focus)) return null;
  if (
    overlay === "delta" &&
    p.supportsRank &&
    p.deltaCapable &&
    p.deltaPairedKeys.has(basket.focus)
  ) {
    return { kind: "rank", measure: basket.focus, value: "delta" };
  }
  if (form === "matrix") return { kind: "matrix", measure: basket.focus };
  if (form === "rank") return { kind: "rank", measure: basket.focus };
  if (form === "series") {
    if (p.singleMeasureOnly || overlay === "paired") {
      return { kind: "series", layers: [layerOf(basket.focus, markOf(basket, basket.focus))] };
    }
    return {
      kind: "series",
      layers: basket.layers.map((l) => layerOf(l.measure, markOf(basket, l.measure))),
    };
  }
  // `form === undefined`: overlay "paired" always projects single focus; otherwise respect structural cardinality.
  if (overlay === "paired") {
    return { kind: "series", layers: [layerOf(basket.focus, markOf(basket, basket.focus))] };
  }
  if (basket.layers.length > 1 && !p.singleMeasureOnly) {
    return {
      kind: "series",
      layers: basket.layers.map((l) => layerOf(l.measure, markOf(basket, l.measure))),
    };
  }
  const rec = recommendPlotForMeasures(p, [basket.focus]);
  if (!rec) return null;
  if (rec.kind === "series") {
    const m = markOf(basket, basket.focus);
    return m ? { kind: "series", layers: [layerOf(basket.focus, m)] } : rec;
  }
  return rec;
}

/** Projects a `comparison` memory (no basket, owns `measure`) while respecting matching `saved.plot` form/mark. */
function projectComparisonSpec(
  measure: string,
  overlay: ComparisonOverlay,
  savedPlot: PlotSpec | undefined,
  p: ResultProfile,
): { spec: PlotSpec | null; underlyingSeries?: PlotLayer; underliesRank: boolean } {
  if (!isNumeric(p, measure)) return { spec: null, underliesRank: false };
  // Inherit explicit form/mark from `saved.plot` ONLY when `saved.plot` is about this exact `measure`.
  let savedForm: ExplicitChartForm | undefined;
  let savedMark: SeriesMark | undefined;
  if (savedPlot) {
    if (savedPlot.kind === "rank" && savedPlot.measure === measure && savedPlot.value !== "delta") {
      savedForm = "rank";
    } else if (savedPlot.kind === "matrix" && savedPlot.measure === measure) {
      savedForm = "matrix";
    } else if (
      savedPlot.kind === "series" &&
      savedPlot.layers.length === 1 &&
      savedPlot.layers[0]!.measure === measure
    ) {
      savedForm = "series";
      savedMark = savedPlot.layers[0]!.mark;
    }
  }
  const basket = makeBasket([layerOf(measure, savedMark)], measure);
  const spec = projectSelectionSpec(basket, savedForm, overlay, p);
  return {
    spec,
    ...(savedForm === "series" && { underlyingSeries: layerOf(measure, savedMark) }),
    underliesRank: savedForm === "rank",
  };
}

function evaluationFromVerdict(verdict: PresentationVerdict): ChartEvaluation {
  if (verdict.status === "ok" && verdict.mode === "chart") {
    const { plot, projection } = verdict;
    if ((plot.kind === "matrix") === (projection.kind === "matrix")) {
      return { kind: "valid", spec: verdict.spec, plot, projection, availability: "drawable" };
    }
  }
  if (verdict.status === "insufficient_data" && verdict.plot && verdict.projection) {
    return {
      kind: "valid",
      spec: verdict.spec ?? plotSpecFromResolved(verdict.plot, true),
      plot: verdict.plot,
      projection: verdict.projection,
      availability: verdict.reason,
      notice: verdict.message,
    };
  }
  if (verdict.status === "invalid") {
    const missing = verdict.code === "MEASURE_UNKNOWN" || verdict.code === "MEASURE_NOT_NUMERIC";
    return {
      kind: "invalid",
      reason: missing ? "focus_lost" : "form_incompatible",
      notice: verdict.message,
    };
  }
  return {
    kind: "invalid",
    reason: "form_incompatible",
    ...(verdict.status === "insufficient_data" && { notice: verdict.message }),
  };
}

function isChartUsable(
  p: ResultProfile,
  evaluation: ChartEvaluation,
  hasExplicitPlot: boolean,
): boolean {
  if (evaluation.kind !== "valid") return false;
  if (evaluation.availability === "drawable") return true;
  return p.rowCount > 0 && (hasExplicitPlot || hasWindowRecovery(evaluation.projection));
}

function toCurrentPlot(spec: PlotSpec): CurrentPlot | null {
  if (spec.kind === "rank" && spec.value === "delta") return null;
  return spec as CurrentPlot;
}

function focusOfPlot(plot: ResolvedPlot): string | undefined {
  return plot.kind === "series"
    ? plot.layers.length === 1
      ? plot.layers[0]!.measure
      : undefined
    : plot.measure;
}

interface EvaluatedChartRequest {
  readonly evaluation: ChartEvaluation;
  readonly origin: PlotOrigin;
  readonly hasExplicitPlot: boolean;
  readonly isBareRequest: boolean;
  readonly underlyingSeries?: PlotLayer;
  readonly underliesRank: boolean;
  readonly focusHint?: string;
}

/** Single interpreter for chart memory (`baseline | comparison | selection`). */
function evaluateChartMemory(
  ctx: StageContext,
  memory: ChartMemory,
  viewport: ViewportState,
): EvaluatedChartRequest {
  const { payload, profile: p } = ctx;
  const saved = payload.view_spec.presentation;

  if (memory.kind === "selection") {
    if (!isNumeric(p, memory.basket.focus)) {
      return {
        evaluation: { kind: "invalid", reason: "focus_lost" },
        origin: "intent",
        hasExplicitPlot: true,
        isBareRequest: false,
        underliesRank: memory.form === "rank",
      };
    }
    const spec = projectSelectionSpec(memory.basket, memory.form, memory.overlay, p);
    if (!spec) {
      return {
        evaluation: {
          kind: "invalid",
          reason: "form_incompatible",
          notice: "当前结果结构不支持绘图，已展示表格。",
        },
        origin: "intent",
        hasExplicitPlot: true,
        isBareRequest: false,
        underliesRank: memory.form === "rank",
      };
    }
    const { verdict } = ctx.resolve({ default_view: "chart", plot: spec }, viewport);
    return {
      evaluation: evaluationFromVerdict(verdict),
      origin: "intent",
      hasExplicitPlot: true,
      isBareRequest: false,
      ...(memory.form === "series" && {
        underlyingSeries: layerOf(memory.basket.focus, markOf(memory.basket, memory.basket.focus)),
      }),
      underliesRank: memory.form === "rank",
      focusHint: memory.basket.focus,
    };
  }

  if (memory.kind === "comparison") {
    if (!isNumeric(p, memory.measure)) {
      return {
        evaluation: { kind: "invalid", reason: "focus_lost" },
        origin: "intent",
        hasExplicitPlot: true,
        isBareRequest: false,
        underliesRank: false,
      };
    }
    const { spec, underlyingSeries, underliesRank } = projectComparisonSpec(
      memory.measure,
      memory.overlay,
      saved?.plot,
      p,
    );
    if (!spec) {
      return {
        evaluation: {
          kind: "invalid",
          reason: "form_incompatible",
          notice: "当前结果结构不支持绘图，已展示表格。",
        },
        origin: "intent",
        hasExplicitPlot: true,
        isBareRequest: false,
        underliesRank,
      };
    }
    const { verdict } = ctx.resolve({ default_view: "chart", plot: spec }, viewport);
    return {
      evaluation: evaluationFromVerdict(verdict),
      origin: "intent",
      hasExplicitPlot: true,
      isBareRequest: false,
      ...(underlyingSeries && { underlyingSeries }),
      underliesRank,
      focusHint: memory.measure,
    };
  }

  if (memory.kind === "chart_fallback") {
    if (saved?.default_view === "chart" && !saved.plot) {
      const { verdict } = ctx.resolve(saved, viewport);
      const bareEval: ChartEvaluation =
        verdict.status === "invalid"
          ? { kind: "invalid", reason: "form_incompatible", notice: verdict.message }
          : evaluationFromVerdict(verdict);
      if (isChartUsable(p, bareEval, false)) {
        return {
          evaluation: bareEval,
          origin: "saved",
          hasExplicitPlot: false,
          isBareRequest: true,
          underliesRank: false,
        };
      }
    }
    const { verdict } = ctx.chartDefault(viewport);
    return {
      evaluation: evaluationFromVerdict(verdict),
      origin: "auto",
      hasExplicitPlot: false,
      isBareRequest: false,
      underliesRank: false,
    };
  }

  // `memory.kind === "baseline"`
  if (saved?.plot) {
    const { verdict } = ctx.resolve({ default_view: "chart", plot: saved.plot }, viewport);
    const underlyingSeries =
      saved.plot.kind === "series" && saved.plot.layers.length === 1
        ? saved.plot.layers[0]
        : undefined;
    return {
      evaluation: evaluationFromVerdict(verdict),
      origin: "saved",
      hasExplicitPlot: true,
      isBareRequest: false,
      ...(underlyingSeries && { underlyingSeries }),
      underliesRank: saved.plot.kind === "rank" && saved.plot.value !== "delta",
      focusHint: saved.plot.kind === "series" ? saved.plot.layers[0]?.measure : saved.plot.measure,
    };
  }
  if (saved?.default_view === "chart") {
    const { verdict } = ctx.resolve(saved, viewport);
    const evaluation: ChartEvaluation =
      verdict.status === "invalid"
        ? { kind: "invalid", reason: "form_incompatible", notice: verdict.message }
        : evaluationFromVerdict(verdict);
    return {
      evaluation,
      origin: "saved",
      hasExplicitPlot: false,
      isBareRequest: true,
      underliesRank: false,
    };
  }
  const { verdict } = ctx.chartDefault(viewport);
  return {
    evaluation: evaluationFromVerdict(verdict),
    origin: "auto",
    hasExplicitPlot: false,
    isBareRequest: false,
    underliesRank: false,
  };
}

function buildDeltaToggle(
  ctx: StageContext,
  chartActive: boolean,
  evaluation: ChartEvaluation | undefined,
  underliesRank: boolean,
): DeltaToggle | undefined {
  const { profile: p } = ctx;
  if (!chartActive || evaluation?.kind !== "valid" || !p.supportsRank) return undefined;
  const { plot } = evaluation;
  if (plot.kind === "rank" && plot.value === "delta") {
    return { active: true, label: underliesRank ? "显示当前值" : "分组对比" };
  }
  if (
    p.compared &&
    ((plot.kind === "series" && plot.layers.length === 1) || plot.kind === "rank")
  ) {
    const mKey = plot.kind === "series" ? plot.layers[0]!.measure : plot.measure;
    if (p.deltaPairedKeys.has(mKey) && ctx.deltaIndex().hasReading(mKey)) {
      return { active: false, label: "显示差值" };
    }
  }
  return undefined;
}

function computeAutoDelta(
  p: ResultProfile,
  session: ReadingSession,
  saved: ViewPresentation | undefined,
  evaluation: ChartEvaluation | undefined,
): boolean {
  if (evaluation?.kind !== "valid") return false;
  if (evaluation.plot.kind !== "rank" || evaluation.plot.value !== "delta") return false;
  const explicitDelta =
    (session.phase === "override" &&
      ((session.chart.kind === "comparison" && session.chart.overlay === "delta") ||
        (session.chart.kind === "selection" && session.chart.overlay === "delta"))) ||
    ((session.phase === "follow" ||
      (session.phase === "override" && session.chart.kind === "baseline")) &&
      saved?.plot?.kind === "rank" &&
      saved.plot.value === "delta");
  if (explicitDelta) return false;
  const totalCategories =
    evaluation.projection.kind === "categorical"
      ? evaluation.projection.totalCategories
      : p.rowCount;
  return totalCategories > MAX_GROUPED_BAR_CATEGORIES;
}

function saveRequestFromChart(evalReq: EvaluatedChartRequest, autoDelta: boolean): SaveRequest {
  const { evaluation } = evalReq;
  if (evaluation.kind === "invalid") {
    return { kind: "broken", reason: evaluation.reason };
  }
  const { spec, plot } = evaluation;
  if (plot.kind === "rank" && plot.value === "delta") {
    return {
      kind: "delta",
      measure: plot.measure,
      ...(evalReq.underlyingSeries && { series: evalReq.underlyingSeries }),
      autoDelta,
    };
  }
  const currentPlot = toCurrentPlot(spec);
  if (evalReq.isBareRequest) {
    return { kind: "bare", expansion: currentPlot };
  }
  if (currentPlot) {
    const focus = evalReq.focusHint ?? focusOfPlot(plot);
    return { kind: "plot", plot: currentPlot, ...(focus && { focus }) };
  }
  return { kind: "broken", reason: "form_incompatible" };
}

function rememberedLayersOf(
  session: ReadingSession,
  saved: ViewPresentation | undefined,
): readonly PlotLayer[] | null {
  if (session.phase === "override" && session.chart.kind === "selection") {
    return session.chart.basket.layers;
  }
  if (
    session.phase === "follow" ||
    (session.phase === "override" && session.chart.kind === "baseline")
  ) {
    return saved?.plot?.kind === "series" ? saved.plot.layers : null;
  }
  return null;
}

/**
 * The SINGLE authoritative interpreter for `(ctx, session)`.
 * Display, action planning, and save planning all consume this one decision without re-deriving
 * intent or special-casing 0-row emptiness.
 */
function interpret(ctx: StageContext, session: ReadingSession): ReadingDecision {
  const { payload, profile: p } = ctx;
  const saved = payload.view_spec.presentation;
  const rememberedLayers = rememberedLayersOf(session, saved);

  // Phase 1: sticky unresolved `focus_lost`
  if (session.phase === "focus_lost") {
    const mode = invalidFallbackMode(p);
    return {
      mode,
      shown: p.rowCount === 0 ? "empty" : mode,
      chart: { kind: "invalid", reason: "focus_lost" },
      origin: "intent",
      chartActive: false,
      focusLost: true,
      chartUnavailable: false,
      autoDelta: false,
      rememberedLayers: null,
      saveSource: {
        sourceProfile: p,
        ...(saved && { baseline: saved }),
        untouched: false,
        request: { kind: "broken", reason: "focus_lost" },
      },
    };
  }

  // Phase 2: untouched `follow`
  if (session.phase === "follow") {
    const opening = openingView(saved);
    if (opening === "table" || opening === "kpi") {
      // Resolve the declared table/kpi surface directly so a stale/delta background `saved.plot`
      // never fails a valid table/kpi surface into `broken`.
      const { verdict } = ctx.resolve({ default_view: opening }, session.viewport);
      if (verdict.status === "invalid") {
        const missing =
          verdict.code === "MEASURE_UNKNOWN" || verdict.code === "MEASURE_NOT_NUMERIC";
        const reason = missing ? "focus_lost" : "form_incompatible";
        const mode = invalidFallbackMode(p);
        return {
          mode,
          shown: p.rowCount === 0 ? "empty" : mode,
          chart: { kind: "invalid", reason, notice: verdict.message },
          origin: "saved",
          chartActive: false,
          focusLost: missing,
          chartUnavailable: !missing,
          notice: verdict.message,
          autoDelta: false,
          rememberedLayers,
          saveSource: {
            sourceProfile: p,
            ...(saved && { baseline: saved }),
            untouched: false,
            request: { kind: "broken", reason },
          },
        };
      }
      const mode: PresentationMode =
        verdict.status === "ok" ? verdict.mode : verdict.fallback === "empty" ? "kpi" : "table";
      return {
        mode,
        shown: p.rowCount === 0 ? "empty" : mode,
        origin: "saved",
        chartActive: false,
        focusLost: false,
        chartUnavailable: false,
        ...(verdict.status === "insufficient_data" && { notice: verdict.message }),
        autoDelta: false,
        rememberedLayers,
        saveSource: {
          sourceProfile: p,
          ...(saved && { baseline: saved }),
          untouched: true,
          request: { kind: "surface", mode: opening },
        },
      };
    }

    if (!opening) {
      const { verdict } = ctx.resolve(saved, session.viewport);
      if (verdict.status === "ok" && verdict.mode === "chart") {
        const evaluation = evaluationFromVerdict(verdict);
        const chartActive = isChartUsable(p, evaluation, false);
        const autoDelta = computeAutoDelta(p, session, saved, evaluation);
        const deltaToggle = buildDeltaToggle(ctx, chartActive, evaluation, false);
        const shown: StagePresentation["shown"] =
          chartActive && evaluation.kind === "valid"
            ? evaluation.plot.kind === "matrix"
              ? "matrix"
              : "chart"
            : p.rowCount === 0
              ? "empty"
              : "table";
        return {
          mode: chartActive ? "chart" : invalidFallbackMode(p),
          shown,
          chart: evaluation,
          origin: "auto",
          chartActive,
          focusLost: false,
          chartUnavailable: !chartActive && p.rowCount > 0,
          autoDelta,
          ...(deltaToggle && { deltaToggle }),
          rememberedLayers,
          saveSource: {
            sourceProfile: p,
            ...(saved && { baseline: saved }),
            untouched: true,
            request: { kind: "auto" },
          },
        };
      }
      const mode: PresentationMode =
        verdict.status === "ok"
          ? verdict.mode
          : verdict.status === "insufficient_data" && verdict.reason === "empty"
            ? "kpi"
            : invalidFallbackMode(p);
      return {
        mode,
        shown: p.rowCount === 0 ? "empty" : mode,
        origin: "auto",
        chartActive: false,
        focusLost: false,
        chartUnavailable: false,
        ...(verdict.status === "insufficient_data" && { notice: verdict.message }),
        autoDelta: false,
        rememberedLayers,
        saveSource: {
          sourceProfile: p,
          ...(saved && { baseline: saved }),
          untouched: true,
          request: { kind: "auto" },
        },
      };
    }

    // `opening === "chart"` (saved explicit chart or saved bare `chart`)
    const evalReq = evaluateChartMemory(ctx, { kind: "baseline" }, session.viewport);
    return decisionFromEvaluatedChart(ctx, session, evalReq, true, rememberedLayers);
  }

  // Phase 3: explicit `override`
  if (session.mode === "table" || session.mode === "kpi") {
    const { verdict } = ctx.resolve({ default_view: session.mode }, session.viewport);
    const mode: PresentationMode =
      verdict.status === "ok"
        ? verdict.mode
        : verdict.status === "insufficient_data"
          ? verdict.fallback === "empty"
            ? "kpi"
            : "table"
          : invalidFallbackMode(p);
    return {
      mode,
      shown: p.rowCount === 0 ? "empty" : mode,
      origin: "intent",
      chartActive: false,
      focusLost: false,
      chartUnavailable: false,
      ...(verdict.status !== "ok" && { notice: verdict.message }),
      autoDelta: false,
      rememberedLayers,
      saveSource: {
        sourceProfile: p,
        ...(saved && { baseline: saved }),
        untouched: false,
        request: { kind: "surface", mode: session.mode },
      },
    };
  }

  // `override` with `mode === "chart"`
  const evalReq = evaluateChartMemory(ctx, session.chart, session.viewport);
  return decisionFromEvaluatedChart(ctx, session, evalReq, false, rememberedLayers);
}

function decisionFromEvaluatedChart(
  ctx: StageContext,
  session: ReadingSession,
  evalReq: EvaluatedChartRequest,
  untouched: boolean,
  rememberedLayers: readonly PlotLayer[] | null,
): ReadingDecision {
  const { payload, profile: p } = ctx;
  const saved = payload.view_spec.presentation;
  const { evaluation } = evalReq;
  const autoDelta = computeAutoDelta(p, session, saved, evaluation);
  const request = saveRequestFromChart(evalReq, autoDelta);
  const saveSource: SaveSource = {
    sourceProfile: p,
    ...(saved && { baseline: saved }),
    untouched: untouched && evaluation.kind === "valid",
    request,
  };

  if (evaluation.kind === "invalid") {
    const mode = invalidFallbackMode(p);
    const focusLost = evaluation.reason === "focus_lost";
    return {
      mode,
      shown: p.rowCount === 0 ? "empty" : mode,
      chart: evaluation,
      origin: evalReq.origin,
      chartActive: false,
      focusLost,
      chartUnavailable: !focusLost && p.rowCount > 0,
      ...(evaluation.notice && { notice: evaluation.notice }),
      autoDelta: false,
      rememberedLayers,
      saveSource,
    };
  }

  const usable = isChartUsable(p, evaluation, evalReq.hasExplicitPlot);
  if (usable) {
    const shown: StagePresentation["shown"] =
      evaluation.availability === "drawable"
        ? evaluation.plot.kind === "matrix"
          ? "matrix"
          : "chart"
        : "table";
    const deltaToggle = buildDeltaToggle(ctx, true, evaluation, evalReq.underliesRank);
    return {
      mode: "chart",
      shown,
      chart: evaluation,
      origin: evalReq.origin,
      chartActive: true,
      focusLost: false,
      chartUnavailable: false,
      ...(evaluation.notice && { notice: evaluation.notice }),
      autoDelta,
      ...(deltaToggle && { deltaToggle }),
      rememberedLayers,
      saveSource,
    };
  }

  const mode = p.rowCount === 0 ? "kpi" : "table";
  return {
    mode,
    shown: p.rowCount === 0 ? "empty" : "table",
    chart: evaluation,
    origin: evalReq.origin,
    chartActive: false,
    focusLost: false,
    chartUnavailable: p.rowCount > 0,
    ...(evaluation.notice && { notice: evaluation.notice }),
    autoDelta: false,
    rememberedLayers,
    saveSource,
  };
}

// ============================================================================
// 3. Action Planning (Single Enter-Chart Strategy + Pure Session Reducer)
// ============================================================================

function releaseIncompatibleForm(
  form: ExplicitChartForm | undefined,
  p: ResultProfile,
): ExplicitChartForm | undefined {
  if (form === "matrix" && !p.supportsMatrix) return undefined;
  if (form === "rank" && !p.supportsRank) return undefined;
  return form;
}

/**
 * Thin enter-chart planner: generates candidate sessions in priority order and validates each
 * exclusively through `interpret(ctx, candidate)` — zero duplicate adjudication.
 */
function planEnterChart(
  ctx: StageContext,
  session: ReadingSession,
  currentDecision: ReadingDecision,
): { plan: ActionPlan; decision: ReadingDecision } | null {
  const { payload, profile: p } = ctx;
  const saved = payload.view_spec.presentation;
  const primary = payload.primary_measure;
  const { viewport } = session;

  if (
    currentDecision.mode === "chart" &&
    currentDecision.chartActive &&
    !currentDecision.focusLost
  ) {
    return { plan: { allowed: true, session }, decision: currentDecision };
  }

  const candidates: ReadingSession[] = [];
  const push = (s: ReadingSession) => {
    if (!candidates.some((c) => sameSession(c, s))) candidates.push(s);
  };

  if (session.phase === "override") {
    // 1. If returning to an untouched baseline that already opens as a chart, return cleanly to `follow`.
    if (session.chart.kind === "baseline") {
      push({ phase: "follow", viewport });
    }
    // 2. Try the exact remembered chart memory in chart mode.
    push({ phase: "override", mode: "chart", chart: session.chart, viewport });

    // 3. Release incompatible explicit form while preserving full basket.
    if (session.chart.kind === "selection") {
      const released = releaseIncompatibleForm(session.chart.form, p);
      if (released !== session.chart.form) {
        push({
          phase: "override",
          mode: "chart",
          chart: { kind: "selection", basket: session.chart.basket, form: released },
          viewport,
        });
      }
    } else if (session.chart.kind === "baseline" && saved?.plot) {
      const parsed = parsePlotSpec(saved.plot, p, primary, true);
      if (parsed) {
        const released = releaseIncompatibleForm(parsed.form, p);
        if (released !== parsed.form) {
          push({
            phase: "override",
            mode: "chart",
            chart: { kind: "selection", basket: parsed.basket, form: released },
            viewport,
          });
        }
      }
    }
  } else if (session.phase === "follow") {
    if (saved?.plot) {
      push({ phase: "override", mode: "chart", chart: { kind: "baseline" }, viewport });
      const parsed = parsePlotSpec(saved.plot, p, primary, true);
      if (parsed) {
        const released = releaseIncompatibleForm(parsed.form, p);
        if (released !== parsed.form) {
          push({
            phase: "override",
            mode: "chart",
            chart: { kind: "selection", basket: parsed.basket, form: released },
            viewport,
          });
        }
      }
    }
  }

  // Fallback: protocol automatic chart default (kept non-sticky via `chart_fallback` when saved
  // bare `chart` or `plot` is only temporarily unusable so recovering readability restores it).
  if (p.rowCount > 0 && p.numericMeasures.length > 0 && ctx.capabilities.kinds.length > 0) {
    push({
      phase: "override",
      mode: "chart",
      chart:
        !saved?.plot && saved?.default_view !== "chart"
          ? { kind: "baseline" }
          : { kind: "chart_fallback" },
      viewport,
    });
  }

  for (const candidate of candidates) {
    const decision = interpret(ctx, candidate);
    if (decision.mode === "chart" && decision.chartActive && !decision.focusLost) {
      return {
        plan: { allowed: true, session: sameSession(session, candidate) ? session : candidate },
        decision,
      };
    }
  }
  return null;
}

/** Extracts the canonical editable selection base without ever stamping `form` from `auto`. */
function editableSelectionOf(
  ctx: StageContext,
  session: ReadingSession,
  decision: ReadingDecision,
): { basket: Basket; form?: ExplicitChartForm; overlay?: ComparisonOverlay } | null {
  const { payload, profile: p } = ctx;
  const saved = payload.view_spec.presentation;
  const primary = payload.primary_measure;

  if (session.phase === "override") {
    if (session.chart.kind === "selection") {
      return {
        basket: session.chart.basket,
        form: session.chart.form,
        overlay: session.chart.overlay,
      };
    }
    if (session.chart.kind === "comparison") {
      const { measure, overlay } = session.chart;
      if (!isNumeric(p, measure)) return null;
      if (saved?.plot) {
        const parsed = parsePlotSpec(saved.plot, p, primary, true);
        if (parsed && parsed.basket.layers.length === 1 && parsed.basket.focus === measure) {
          return { basket: parsed.basket, form: parsed.form, overlay };
        }
      }
      return { basket: makeBasket([layerOf(measure)], measure, undefined, primary), overlay };
    }
  }

  if (decision.chartActive && decision.chart?.kind === "valid") {
    if (decision.origin === "saved" && saved?.plot) {
      return parsePlotSpec(saved.plot, p, primary, true);
    }
    return parsePlotSpec(plotSpecFromResolved(decision.chart.plot, true), p, primary, false);
  }

  const entered = planEnterChart(ctx, session, decision);
  if (!entered) return null;
  return editableSelectionOf(ctx, entered.plan.session, entered.decision);
}

function planActionWithCtx(
  ctx: StageContext,
  session: ReadingSession,
  action: StageAction,
  providedDecision?: ReadingDecision,
  providedEnter?: { plan: ActionPlan; decision: ReadingDecision } | null,
): ActionPlan {
  const deny = (reason: string): ActionPlan => ({ allowed: false, session, reason });
  const noop = (): ActionPlan => ({ allowed: true, session });
  const accept = (next: ReadingSession): ActionPlan => ({
    allowed: true,
    session: sameSession(session, next) ? session : next,
  });

  const { payload, profile: p } = ctx;
  const primary = payload.primary_measure;

  if (action.type === "set_show_all_categories") {
    return accept({
      ...session,
      viewport: { ...session.viewport, showAllCategories: action.showAll },
    });
  }
  if (action.type === "set_selected_series") {
    return accept({
      ...session,
      viewport: { ...session.viewport, selectedSeries: action.selectedSeries },
    });
  }

  const decision = providedDecision ?? interpret(ctx, session);
  const currentChartMemory: ChartMemory =
    session.phase === "override" ? session.chart : { kind: "baseline" };

  switch (action.type) {
    case "switch_mode": {
      if (action.mode !== "chart") {
        if (decision.mode === action.mode && !decision.focusLost) return noop();
        if (action.mode === "kpi") {
          const canKpi =
            p.allMeasures.length > 0 &&
            (openingView(payload.view_spec.presentation) === "kpi" || ctx.capabilities.can_kpi);
          if (!canKpi) return deny("当前结果不支持指标卡");
        }
        return accept({
          phase: "override",
          mode: action.mode,
          chart: session.phase === "focus_lost" ? { kind: "baseline" } : currentChartMemory,
          viewport: session.viewport,
        });
      }
      if (decision.mode === "chart" && decision.chartActive && !decision.focusLost) return noop();
      const entered =
        providedEnter !== undefined ? providedEnter : planEnterChart(ctx, session, decision);
      return entered ? accept(entered.plan.session) : deny("当前结果无法成图");
    }

    case "set_form": {
      if (!p.hasReadableFigure) return deny("当前结果没有可读数值");
      // Compositional law (A4): direct form selection from table/kpi === switch_mode(chart) -> set_form.
      if (decision.mode !== "chart" || !decision.chartActive || decision.focusLost) {
        const entered =
          providedEnter !== undefined ? providedEnter : planEnterChart(ctx, session, decision);
        if (!entered) return deny("当前结果无法成图");
        const nested = planActionWithCtx(ctx, entered.plan.session, action, entered.decision);
        return nested.allowed ? accept(nested.session) : deny(nested.reason ?? "目标图型不可用");
      }
      const activePlot = decision.chart?.kind === "valid" ? decision.chart.plot : undefined;
      if (activePlot && chartFormOf(activePlot) === action.form) return noop();

      const base = editableSelectionOf(ctx, session, decision);
      if (!base) return deny("当前结果无法成图");

      let nextBasket: Basket;
      let nextForm: ExplicitChartForm;
      if (action.form === "rank" || action.form === "matrix") {
        nextBasket = base.basket;
        nextForm = action.form;
      } else if (action.form === "combo") {
        if (p.singleMeasureOnly || base.basket.layers.length < 2) {
          return deny("组合图需要至少两项同图指标");
        }
        nextBasket = makeBasket(base.basket.layers, base.basket.focus, undefined, primary);
        nextForm = "series";
      } else {
        // `bar` or `line`: preserve multi-layer basket & original per-layer marks via `uniformMark`.
        nextBasket =
          base.basket.layers.length === 1
            ? makeBasket(
                [layerOf(base.basket.focus, action.form)],
                base.basket.focus,
                undefined,
                primary,
              )
            : makeBasket(base.basket.layers, base.basket.focus, action.form, primary);
        nextForm = "series";
      }

      const nextOverlay = base.overlay === "delta" ? undefined : base.overlay;
      const spec = projectSelectionSpec(nextBasket, nextForm, nextOverlay, p);
      if (!spec) return deny("目标图型在当前结构下不可用");
      const validated = validatePlot(p, spec);
      if (!validated.ok) return deny(validated.message);
      if (chartFormOf(validated.plot) !== action.form) {
        return deny("目标图型与当前结果形态不匹配");
      }
      const candidate: ReadingSession = {
        phase: "override",
        mode: "chart",
        chart: {
          kind: "selection",
          basket: nextBasket,
          form: nextForm,
          ...(nextOverlay && { overlay: nextOverlay }),
        },
        viewport: session.viewport,
      };
      const evalNext = interpret(ctx, candidate);
      if (!evalNext.chartActive) return deny("目标图型在当前数据下无法成图");
      return accept(candidate);
    }

    case "toggle_measure": {
      if (!p.hasReadableFigure) return deny("当前结果没有可读数值");
      if (!isNumeric(p, action.key) || decision.mode !== "chart" || !decision.chartActive) {
        return deny("指标不可绘制");
      }
      const base = editableSelectionOf(ctx, session, decision);
      if (!base) return deny("当前结果无法成图");
      const activePlot = decision.chart?.kind === "valid" ? decision.chart.plot : undefined;
      const visualKind: ExplicitChartForm =
        base.form ??
        (activePlot?.kind === "matrix"
          ? "matrix"
          : activePlot?.kind === "rank" && activePlot.value !== "delta"
            ? "rank"
            : "series");

      if (visualKind === "matrix") {
        if (action.key === base.basket.focus) return noop();
        const next = changeBasket(p, base.basket, { kind: "focus", key: action.key }, primary);
        if (!next.ok) return deny(next.reason);
        return accept({
          phase: "override",
          mode: "chart",
          chart: { kind: "selection", basket: next.basket, ...(base.form && { form: base.form }) },
          viewport: session.viewport,
        });
      }

      if (p.singleMeasureOnly) {
        const nested = planActionWithCtx(
          ctx,
          session,
          { type: "select_measure", key: action.key },
          decision,
        );
        return nested.allowed ? accept(nested.session) : deny(nested.reason ?? "指标不可绘制");
      }

      if (visualKind === "rank") {
        if (action.key === base.basket.focus) return noop();
        if (!p.supportsSeries) {
          const next = changeBasket(p, base.basket, { kind: "focus", key: action.key }, primary);
          if (!next.ok) return deny(next.reason);
          return accept({
            phase: "override",
            mode: "chart",
            chart: {
              kind: "selection",
              basket: next.basket,
              ...(base.form && { form: base.form }),
              ...(base.overlay && { overlay: base.overlay }),
            },
            viewport: session.viewport,
          });
        }
        const paired = changeBasket(
          p,
          base.basket,
          { kind: "pair_from_focus", withKey: action.key },
          primary,
        );
        if (!paired.ok) return deny(paired.reason);
        // Releasing `"rank"` never fabricates `"series"` (A1).
        const nextForm = base.form === "rank" ? undefined : base.form;
        return accept({
          phase: "override",
          mode: "chart",
          chart: { kind: "selection", basket: paired.basket, ...(nextForm && { form: nextForm }) },
          viewport: session.viewport,
        });
      }

      const toggled = changeBasket(
        p,
        base.basket,
        { kind: "toggle_series", key: action.key },
        primary,
      );
      if (!toggled.ok) return deny(toggled.reason);
      return accept({
        phase: "override",
        mode: "chart",
        chart: {
          kind: "selection",
          basket: toggled.basket,
          ...(base.form && { form: base.form }),
          ...(base.overlay && { overlay: base.overlay }),
        },
        viewport: session.viewport,
      });
    }

    case "select_measure": {
      if (!p.hasReadableFigure) return deny("当前结果没有可读数值");
      if (!isNumeric(p, action.key)) return deny("指标不可绘制");

      // Strict idempotency: re-selecting the already-drawn single measure never mutates or freezes auto-delta.
      const activePlot =
        decision.mode === "chart" &&
        decision.chartActive &&
        !decision.focusLost &&
        decision.chart?.kind === "valid"
          ? decision.chart.plot
          : undefined;
      const activeSingleKey = activePlot ? focusOfPlot(activePlot) : undefined;
      if (activeSingleKey === action.key) return noop();

      const base = editableSelectionOf(ctx, session, decision);
      const savedWasDelta =
        (session.phase === "follow" ||
          (session.phase === "override" && session.chart.kind === "baseline")) &&
        payload.view_spec.presentation?.plot?.kind === "rank" &&
        payload.view_spec.presentation.plot.value === "delta";
      const explicitDelta =
        base?.overlay === "delta" || (base?.overlay === undefined && savedWasDelta);
      const nextOverlay: ComparisonOverlay | undefined = explicitDelta
        ? p.deltaPairedKeys.has(action.key)
          ? "delta"
          : undefined
        : base?.overlay === "paired"
          ? "paired"
          : undefined;

      if (!base) {
        const basket = makeBasket([layerOf(action.key)], action.key, undefined, primary);
        return accept({
          phase: "override",
          mode: "chart",
          chart: { kind: "selection", basket, ...(nextOverlay && { overlay: nextOverlay }) },
          viewport: session.viewport,
        });
      }

      const singleFocusProjection =
        p.singleMeasureOnly || base.form === "matrix" || base.form === "rank";
      if (singleFocusProjection && base.basket.layers.some((l) => l.measure === action.key)) {
        const basket = makeBasket(base.basket.layers, action.key, base.basket.uniformMark, primary);
        return accept({
          phase: "override",
          mode: "chart",
          chart: {
            kind: "selection",
            basket,
            ...(base.form && { form: base.form }),
            ...(nextOverlay && { overlay: nextOverlay }),
          },
          viewport: session.viewport,
        });
      }

      // Preserve `action.key`'s own explicit mark if already in basket; only inherit single-layer mark when switching a 1-layer series.
      const ownLayer = base.basket.layers.find((l) => l.measure === action.key);
      const chosenMark = ownLayer
        ? markOf(base.basket, action.key)
        : base.form === "series" && base.basket.layers.length === 1
          ? markOf(base.basket, base.basket.focus)
          : undefined;
      const basket = makeBasket([layerOf(action.key, chosenMark)], action.key, undefined, primary);
      return accept({
        phase: "override",
        mode: "chart",
        chart: {
          kind: "selection",
          basket,
          ...(base.form && { form: base.form }),
          ...(nextOverlay && { overlay: nextOverlay }),
        },
        viewport: session.viewport,
      });
    }

    case "set_layer_mark": {
      if (!p.hasReadableFigure) return deny("当前结果没有可读数值");
      if (
        decision.mode !== "chart" ||
        decision.shown !== "chart" ||
        decision.chart?.kind !== "valid" ||
        decision.chart.plot.kind !== "series"
      ) {
        return deny("当前图型不支持逐层切换柱/线");
      }
      const activeLayer = decision.chart.plot.layers.find((l) => l.measure === action.key);
      if (!activeLayer) return deny("指标不在当前图表中");
      if (activeLayer.mark === action.mark) return noop();

      const base = editableSelectionOf(ctx, session, decision);
      if (!base?.basket.layers.some((l) => l.measure === action.key)) {
        return deny("指标不在当前图表中");
      }
      const nextLayers = base.basket.layers.map((l) =>
        layerOf(l.measure, l.measure === action.key ? action.mark : markOf(base.basket, l.measure)),
      ) as [PlotLayer, ...PlotLayer[]];
      const nextBasket = makeBasket(nextLayers, base.basket.focus, undefined, primary);
      const spec = projectSelectionSpec(nextBasket, "series", base.overlay, p);
      if (!spec || !validatePlot(p, spec).ok) return deny("目标标记组合不合法");
      return accept({
        phase: "override",
        mode: "chart",
        chart: {
          kind: "selection",
          basket: nextBasket,
          form: "series",
          ...(base.overlay && { overlay: base.overlay }),
        },
        viewport: session.viewport,
      });
    }

    case "select_all_measures": {
      if (!canDrawAllNumericMeasures(payload, p)) {
        return deny("当前结果无法将全部指标画在同一张图上");
      }
      const activePlot = decision.chart?.kind === "valid" ? decision.chart.plot : undefined;
      const hasOverlay =
        session.phase === "override" &&
        ((session.chart.kind === "comparison" && session.chart.overlay !== undefined) ||
          (session.chart.kind === "selection" && session.chart.overlay !== undefined));
      if (
        !hasOverlay &&
        decision.mode === "chart" &&
        decision.chartActive &&
        !decision.focusLost &&
        activePlot?.kind === "series" &&
        activePlot.layers.length === p.numericMeasures.length
      ) {
        return noop();
      }

      const sourceBase =
        session.phase === "override" && session.chart.kind === "selection"
          ? { basket: session.chart.basket, form: session.chart.form }
          : payload.view_spec.presentation?.plot
            ? parsePlotSpec(payload.view_spec.presentation.plot, p, primary, true)
            : null;

      const seedBasket =
        sourceBase?.basket ??
        makeBasket(
          [layerOf(primary && isNumeric(p, primary) ? primary : p.numericMeasures[0]!.key)],
          primary && isNumeric(p, primary) ? primary : p.numericMeasures[0]!.key,
          undefined,
          primary,
        );
      const expanded = changeBasket(p, seedBasket, { kind: "all" }, primary);
      if (!expanded.ok) return deny(expanded.reason);
      // Measure expansion never fabricates `"series"` when no series form was locked (A1).
      const nextForm = sourceBase?.form === "series" ? "series" : undefined;
      return accept({
        phase: "override",
        mode: "chart",
        chart: {
          kind: "selection",
          basket: expanded.basket,
          ...(nextForm && { form: nextForm }),
        },
        viewport: session.viewport,
      });
    }

    case "toggle_delta": {
      if (
        !p.hasReadableFigure ||
        decision.mode !== "chart" ||
        !decision.chartActive ||
        !decision.deltaToggle ||
        decision.chart?.kind !== "valid"
      ) {
        return deny("当前图表不支持差值切换");
      }
      const nextOverlay: ComparisonOverlay = decision.deltaToggle.active ? "paired" : "delta";
      if (session.phase === "override" && session.chart.kind === "selection") {
        return accept({
          phase: "override",
          mode: "chart",
          chart: { ...session.chart, overlay: nextOverlay },
          viewport: session.viewport,
        });
      }
      const actedMeasure = focusOfPlot(decision.chart.plot);
      if (!actedMeasure) return deny("当前图表不支持差值切换");
      return accept({
        phase: "override",
        mode: "chart",
        chart: { kind: "comparison", measure: actedMeasure, overlay: nextOverlay },
        viewport: session.viewport,
      });
    }

    case "plot_columns": {
      if (!p.hasReadableFigure || action.keys.length === 0) return deny("没有可绘指标");
      const uniqueKeys = [...new Set(action.keys)];
      const rec = recommendPlotForMeasures(p, uniqueKeys);
      if (!rec) return deny("所选列无法组成合法图表");
      const layers = uniqueKeys.map((k) => layerOf(k)) as [PlotLayer, ...PlotLayer[]];
      const basket = makeBasket(layers, layers[0].measure, undefined, primary);
      const candidate: ReadingSession = {
        phase: "override",
        mode: "chart",
        chart: { kind: "selection", basket },
        viewport: session.viewport,
      };
      const preview = interpret(ctx, candidate);
      if (preview.shown === "chart" || preview.shown === "matrix") return accept(candidate);
      const projection = preview.chart?.kind === "valid" && preview.chart.projection;
      if (projection && projection.kind === "categorical" && projection.hiddenReadings) {
        const expanded = {
          ...candidate,
          viewport: { ...candidate.viewport, showAllCategories: true },
        };
        const full = interpret(ctx, expanded);
        if (full.shown === "chart" || full.shown === "matrix")
          return { ...accept(expanded), notice: `将展开全部 ${projection.totalCategories} 项绘制` };
        return deny(full.notice ?? "展开全部后仍无法成图");
      }
      return deny(preview.notice ?? "所选列在当前数据下无法成图");
    }
  }
}

/** Pure, previewable action planner sharing one protocol context. */
export function planAction(
  payload: CrystalBoxPayload,
  session: ReadingSession,
  action: StageAction,
): ActionPlan {
  return planActionWithCtx(createPresentationContext(payload), session, action);
}

/** Pure reducer over canonical `ReadingSession`; delegates completely to `planAction`. */
export function reduceSession(
  session: ReadingSession,
  action: StageAction,
  payload: CrystalBoxPayload,
): ReadingSession {
  const plan = planAction(payload, session, action);
  return plan.allowed ? plan.session : session;
}

// ============================================================================
// 4. Pure Target-Driven Save Projection (`planSavePresentation`)
// ============================================================================

/** Convenience snapshot for standalone callers without an active reading session. */
export function saveSourceForPayload(
  payload: CrystalBoxPayload,
  session: ReadingSession = emptySession(),
): SaveSource {
  return {
    ...interpret(createPresentationContext(payload), session).saveSource,
    businessComparison: !!payload.view_spec.compare_to,
  };
}

/** Extracts the default presentation from a `SavePlan` (`undefined` means inherit). */
export function defaultPresentationOf(plan: SavePlan): ViewPresentation | undefined {
  if (plan.kind === "inherit") return undefined;
  if (plan.kind === "replace") return plan.presentation;
  return plan.options[0].presentation;
}

function formLabelOf(form: ChartForm): string {
  switch (form) {
    case "line":
      return "折线图";
    case "bar":
      return "柱状图";
    case "combo":
      return "组合图";
    case "rank":
      return "排行条";
    case "matrix":
      return "透视表";
  }
}

function isBaselineValidOnTarget(
  baseline: ViewPresentation | undefined,
  targetProfile: ResultProfile,
  target: SaveTarget,
): boolean {
  if (!baseline) return true;
  if (baseline.plot) {
    if (!validatePlot(targetProfile, baseline.plot).ok) return false;
    if (baseline.default_view === "kpi") return targetProfile.allMeasures.length > 0;
    return true;
  }
  if (baseline.default_view === "kpi") return targetProfile.allMeasures.length > 0;
  if (baseline.default_view === "chart") {
    if (
      target.kind === "rebind" &&
      targetProfile.numericMeasures.length > 1 &&
      !targetProfile.isMultiClock
    ) {
      return false;
    }
    return validateBareChart(targetProfile).ok;
  }
  return true;
}

function planPlotOnTarget(
  plot: CurrentPlot,
  focus: string | undefined,
  targetProfile: ResultProfile,
  tableOption: SaveOption,
  autoOption: SaveOption,
): SavePlan {
  if (validatePlot(targetProfile, plot).ok) {
    return {
      kind: "replace",
      presentation: normalizePresentation({ default_view: "chart", plot })!,
    };
  }

  const titleOf = (key: string) => own(targetProfile.colByKey, key)?.title ?? key;
  const options: SaveOption[] = [];
  let reason = "当前图表形态在目标视图结构下不适用，请选择保存后的展示方式。";

  if (
    plot.kind === "series" &&
    plot.layers.length > 1 &&
    targetProfile.isMultiClock &&
    targetProfile.dimensions.length === 1
  ) {
    reason = "目标时间范围为多时点分组趋势，一次仅支持展示 1 项指标。";
    const orderedLayers = focus
      ? [
          ...plot.layers.filter((l) => l.measure === focus),
          ...plot.layers.filter((l) => l.measure !== focus),
        ]
      : plot.layers;
    for (const layer of orderedLayers) {
      const singlePlot: PlotSpec = { kind: "series", layers: [layerOf(layer.measure, layer.mark)] };
      const res = validatePlot(targetProfile, singlePlot);
      if (!res.ok) continue;
      const formLabel = formLabelOf(chartFormOf(res.plot));
      const name = titleOf(layer.measure);
      options.push({
        id: `series:${layer.measure}`,
        label: `${name} · ${formLabel}`,
        description: `保留「${name}」按${formLabel}展示`,
        presentation: normalizePresentation({ default_view: "chart", plot: singlePlot })!,
      });
    }
    options.push({ ...tableOption, description: "以完整数据表保存全部指标" });
  } else if (targetProfile.isMultiClock) {
    reason = "目标时间范围为多时点，原单时点图型不适用。";
    const m = plot.kind === "series" ? plot.layers[0]?.measure : plot.measure;
    if (m) {
      const explicitMark =
        plot.kind === "series" ? plot.layers.find((l) => l.measure === m)?.mark : undefined;
      const trendPlot: PlotSpec = { kind: "series", layers: [layerOf(m, explicitMark)] };
      const res = validatePlot(targetProfile, trendPlot);
      if (res.ok) {
        const formLabel = formLabelOf(chartFormOf(res.plot));
        options.push({
          id: "trend_series",
          label: formLabel,
          description: `目标时间范围为多时点，按${formLabel}展示`,
          presentation: normalizePresentation({ default_view: "chart", plot: trendPlot })!,
        });
      }
    }
    options.push(tableOption);
  } else if (!targetProfile.isMultiClock && targetProfile.dimensions.length === 0) {
    reason = "目标时间范围为单时点且无分组维度，无法绘制趋势图。";
    if (targetProfile.canKpi) {
      options.push({
        id: "kpi",
        label: "指标卡",
        description: "按单时点指标卡展示",
        presentation: { default_view: "kpi" },
      });
    }
    options.push(tableOption);
  } else {
    options.push(autoOption, tableOption);
  }

  return { kind: "choose", reason, options: options as [SaveOption, ...SaveOption[]] };
}

/**
 * Pure target projection over an already-interpreted `SaveSource`.
 * Never inspects raw rows, never invokes `projectSelectionSpec`, and never checks `shown === "empty"`.
 */
export function planSavePresentation(
  source: SaveSource,
  target: SaveTarget = { kind: "source" },
): SavePlan {
  const { sourceProfile, baseline, untouched, request } = source;
  const targetMultiClock =
    target.kind === "source" ? sourceProfile.isMultiClock : target.clock === "multi";
  const targetProfile = profileForTargetClock(
    sourceProfile,
    targetMultiClock,
    target.kind === "source",
  );
  const baselineValidOnTarget = isBaselineValidOnTarget(baseline, targetProfile, target);

  const tableOption: SaveOption = {
    id: "table",
    label: "表格",
    description: "以完整数据表保存",
    presentation: { default_view: "table" },
  };
  const autoOption: SaveOption = {
    id: "auto",
    label: "自动适配",
    description: "清除原图表设置，由目标结果自动决定展示方式",
    presentation: { default_view: "auto" },
  };

  switch (request.kind) {
    case "auto":
      return baselineValidOnTarget
        ? { kind: "inherit" }
        : { kind: "replace", presentation: { default_view: "auto" } };

    case "surface":
      if (untouched && !baseline?.plot && baselineValidOnTarget) {
        return { kind: "inherit" };
      }
      return { kind: "replace", presentation: { default_view: request.mode } };

    case "broken":
      return {
        kind: "choose",
        reason:
          request.reason === "focus_lost"
            ? "原图表聚焦的指标已不存在，请选择保存后的展示方式。"
            : "原图表形态与当前结果结构不兼容，请选择保存后的展示方式。",
        options: [autoOption, tableOption],
      };

    case "delta": {
      if (untouched && request.autoDelta && baselineValidOnTarget) {
        return { kind: "inherit" };
      }
      if (source.businessComparison && targetProfile.supportsRank) {
        return {
          kind: "replace",
          presentation: {
            default_view: "chart",
            plot: { kind: "rank", measure: request.measure, value: "delta" },
          },
        };
      }
      const options: SaveOption[] = [];
      const rankPlot: PlotSpec = { kind: "rank", measure: request.measure };
      if (validatePlot(targetProfile, rankPlot).ok) {
        options.push({
          id: "rank_current",
          label: "当前值排行",
          description: "按当前侧数值排行展示",
          presentation: { default_view: "chart", plot: rankPlot },
        });
      }
      if (request.series || (options.length === 0 && targetProfile.isMultiClock)) {
        const seriesPlot: PlotSpec = {
          kind: "series",
          layers: [layerOf(request.measure, request.series?.mark)],
        };
        const validated = validatePlot(targetProfile, seriesPlot);
        if (validated.ok) {
          const label = formLabelOf(chartFormOf(validated.plot));
          const clockShifted = targetMultiClock !== sourceProfile.isMultiClock;
          options.push({
            id: "underlying_series",
            label,
            description: clockShifted
              ? `在目标时间范围下按${label}展示（当前侧数据）`
              : `保留原${label}（当前侧数据）`,
            presentation: { default_view: "chart", plot: seriesPlot },
          });
        }
      }
      options.push(tableOption);
      return {
        kind: "choose",
        reason: "目标视图不支持当前差值排行，请选择展示方式。",
        options: options as [SaveOption, ...SaveOption[]],
      };
    }

    case "bare": {
      if (untouched && baselineValidOnTarget) {
        return { kind: "inherit" };
      }
      if (request.expansion) {
        return planPlotOnTarget(
          request.expansion,
          undefined,
          targetProfile,
          tableOption,
          autoOption,
        );
      }
      const allowBare =
        target.kind === "source"
          ? validateBareChart(targetProfile).ok
          : validateBareChart(targetProfile).ok &&
            !(targetProfile.numericMeasures.length > 1 && !targetProfile.isMultiClock);
      if (allowBare) {
        return { kind: "replace", presentation: { default_view: "chart" } };
      }
      return {
        kind: "choose",
        reason: "当前图表设置无法在目标视图中直接重放，请选择保存后的展示方式。",
        options: [autoOption, tableOption],
      };
    }

    case "plot": {
      if (untouched && baselineValidOnTarget && baseline?.plot !== undefined) {
        return { kind: "inherit" };
      }
      return planPlotOnTarget(request.plot, request.focus, targetProfile, tableOption, autoOption);
    }
  }
}

// ============================================================================
// 5. Stage Assembly (Compile Final Winner At Most Once)
// ============================================================================

/**
 * The single answer to what a card shows for `payload` and its canonical `ReadingSession`.
 * Analyzes `payload` once, builds delta indices lazily at most once, runs all menu/entry previews
 * with zero chart compilation, and compiles the winning chart or matrix at most once.
 */
export function resolveStagePresentation(
  payload: CrystalBoxPayload,
  provided?: ReadingSession,
): StagePresentation {
  const session = provided ?? emptySession();
  const ctx = createPresentationContext(payload);
  const { profile: p, capabilities } = ctx;
  const decision = interpret(ctx, session);
  const { focusLost, chartUnavailable, notice } = decision;
  const comparison = payload.comparison;
  const onlyReference =
    !p.hasReadableFigure &&
    !!comparison?.measure_pairs.length &&
    !comparison.structurally_incompatible &&
    !!(
      comparison.reference_only?.length ||
      comparison.reference_rows?.length ||
      comparison.deltas.length
    );
  const mode = onlyReference ? "table" : decision.mode;
  const shown = onlyReference ? "table" : decision.shown;

  const activePlot =
    decision.chartActive && decision.chart?.kind === "valid" ? decision.chart.plot : undefined;
  const activeProjection =
    decision.chartActive && decision.chart?.kind === "valid"
      ? decision.chart.projection
      : undefined;

  const entered = planEnterChart(ctx, session, decision);
  const previewPlot =
    activePlot ??
    (entered?.decision.chartActive && entered.decision.chart?.kind === "valid"
      ? entered.decision.chart.plot
      : undefined);
  const canChart = Boolean(activePlot || previewPlot);

  const canKpi =
    p.allMeasures.length > 0 &&
    (mode === "kpi" ||
      openingView(payload.view_spec.presentation) === "kpi" ||
      capabilities.can_kpi);
  const modes: PresentationMode[] = !p.hasReadableFigure
    ? [p.rowCount === 0 && !onlyReference ? "kpi" : "table"]
    : p.rowCount === 0
      ? ["kpi"]
      : p.isPureKpi
        ? [
            "kpi",
            ...(canChart ? (["chart"] as const) : []),
            ...(p.dimensions.length > 0 || p.allMeasures.length > 1 || mode === "table"
              ? (["table"] as const)
              : []),
          ]
        : [
            ...(canKpi ? (["kpi"] as const) : []),
            ...(canChart ? (["chart"] as const) : []),
            "table",
          ];

  const activeForm = activePlot ? chartFormOf(activePlot) : undefined;
  const previewForm = previewPlot ? chartFormOf(previewPlot) : undefined;
  const availableForms = !p.hasReadableFigure
    ? []
    : CHART_FORMS_ORDER.filter(
        (form) =>
          planActionWithCtx(ctx, session, { type: "set_form", form }, decision, entered).allowed,
      );

  // Compile winning chart or matrix AT MOST ONCE (ZERO compilation on table/kpi/empty/probing — P1).
  let compiled: CompiledCrystalChart | null = null;
  let matrix: CompiledCrystalMatrix | null = null;
  if (mode === "chart" && activePlot && activeProjection) {
    if (activePlot.kind === "matrix" && activeProjection.kind === "matrix") {
      if (shown === "matrix") {
        matrix = compileResolvedMatrix(payload, activePlot, activeProjection, p);
      }
    } else if (activePlot.kind !== "matrix" && activeProjection.kind !== "matrix") {
      const built = compileResolvedChart(
        payload,
        activePlot,
        activeProjection,
        p,
        ctx.deltaIndex(),
      );
      if (built) {
        compiled =
          shown === "table"
            ? {
                ...built,
                undrawable:
                  built.undrawable ??
                  (activeProjection.undrawable === "one_clock" ? "one_clock" : "no_readings"),
              }
            : built;
      }
    }
  }

  const selectedKey = activePlot && focusOfPlot(activePlot);
  const focus = shown === "chart" || shown === "matrix" ? selectedKey : undefined;
  const column = selectedKey ? own(p.colByKey, selectedKey) : undefined;
  const multiple = p.supportsSeries && !p.singleMeasureOnly;
  let measureControl: MeasureControl = { kind: "none" };
  if (p.hasReadableFigure && p.numericMeasures.length > 1) {
    const options = orderedMeasureCandidates(p, payload.primary_measure);
    if (mode === "chart" && activePlot) {
      if (multiple) {
        measureControl = {
          kind: "chart_measure",
          selection: "editor",
          options,
          column,
          activePlot,
          rememberedSelection: decision.rememberedLayers,
          together: canDrawAllNumericMeasures(payload, p),
          canEditMarks: shown === "chart" && activePlot.kind === "series",
        };
      } else if (column) {
        measureControl = { kind: "chart_measure", selection: "single", options, column };
      }
    } else if (
      mode === "table" &&
      shown === "table" &&
      capabilities.kinds.length &&
      p.rowCount >= 2
    ) {
      measureControl = {
        kind: "create_plot",
        options,
        selection: multiple ? "multiple" : "single",
      };
    }
  } else if (mode === "chart" && column) {
    measureControl = { kind: "label", column };
  }

  return {
    modes,
    mode,
    shown,
    stageKind: p.stageKind,
    capabilities,
    measureControl,
    ...(activePlot && { activePlot }),
    ...(activeForm && { activeForm }),
    ...(previewPlot && { previewPlot }),
    ...(previewForm && { previewForm }),
    availableForms,
    compiled,
    matrix,
    ...(focus && { focus }),
    ...(decision.deltaToggle && { deltaToggle: decision.deltaToggle }),
    autoDelta: decision.autoDelta,
    focusLost,
    chartUnavailable,
    ...(notice && { notice }),
    saveSource: { ...decision.saveSource, businessComparison: !!payload.view_spec.compare_to },
  };
}

// ============================================================================
// 6. Session Re-Scoping Across Recomputations (`scopeSession`)
// ============================================================================

function contextOf(payload: CrystalBoxPayload): PayloadContext {
  const p = analyzeResult(payload);
  const measures = new Map<string, MeasureSignature>();
  for (const col of payload.columns) {
    if (col.role !== "measure") continue;
    measures.set(col.key, {
      origin: columnOrigin(payload, col.key),
      scalar: col.scalar,
      quantity: col.quantity,
      valueUnit: canonical(col.value_unit ?? null),
    });
  }
  const dims = payload.columns.filter((c) => c.role === "dimension").map((c) => c.key);
  return {
    dims,
    measures,
    multiClock: p.isMultiClock,
    dimCount: dims.length,
    comparisonKind: payload.comparison?.kind,
    comparisonReferenceMetricsKey: canonical(payload.comparison?.slice?.metrics ?? null),
    deltaCapable: p.deltaCapable,
    pairedKeys: [...p.deltaPairedKeys].toSorted(),
    pairSignatures: p.pairSignatures,
    singleMeasureOnly: p.singleMeasureOnly,
    presetKey: canonical(normalizePresentation(payload.view_spec.presentation) ?? null),
    presetOpening: openingView(payload.view_spec.presentation),
    presetMeasures: presentationMeasures(payload.view_spec.presentation),
  };
}

function sameLayout(a: PayloadContext, b: PayloadContext): boolean {
  if (
    a.multiClock !== b.multiClock ||
    a.comparisonKind !== b.comparisonKind ||
    a.comparisonReferenceMetricsKey !== b.comparisonReferenceMetricsKey ||
    a.deltaCapable !== b.deltaCapable ||
    !sameStringList(a.pairSignatures, b.pairSignatures) ||
    a.dims.length !== b.dims.length ||
    a.measures.size !== b.measures.size
  ) {
    return false;
  }
  for (let i = 0; i < a.dims.length; i++) {
    if (a.dims[i] !== b.dims[i]) return false;
  }
  for (const [key, sigA] of a.measures) {
    const sigB = b.measures.get(key);
    if (
      !sigB ||
      !sameOrigin(sigA.origin, sigB.origin) ||
      sigA.scalar !== sigB.scalar ||
      sigA.quantity !== sigB.quantity ||
      sigA.valueUnit !== sigB.valueUnit
    ) {
      return false;
    }
  }
  return true;
}

/** Keeps compatible layers in original order while guaranteeing `focus` is never evicted for `layers[0]`. */
function filterCompatibleLayers(
  layers: readonly PlotLayer[],
  focus: string | undefined,
  p: ResultProfile,
): PlotLayer[] {
  const focusLayer = focus ? layers.find((l) => l.measure === focus) : undefined;
  const keptSet = new Set<string>();
  const keptCols: OutputColumn[] = [];
  const tryAdd = (layer: PlotLayer) => {
    if (keptSet.has(layer.measure)) return;
    const col = own(p.colByKey, layer.measure);
    if (col?.role !== "measure" || col.scalar !== "number") return;
    if (keptCols.length > 0 && !measureAxisCompatible(keptCols, col)) return;
    keptSet.add(layer.measure);
    keptCols.push(col);
  };
  if (focusLayer) tryAdd(focusLayer);
  for (const layer of layers) tryAdd(layer);
  return layers.filter((l) => keptSet.has(l.measure));
}

/**
 * Re-scopes `ReadingSession` after a payload update:
 * - Strictly idempotent when structural context + preset are unchanged (temporary empty rows/reference stay untouched).
 * - `focus_lost` is sticky across ALL recomputations until the reader explicitly takes a stage action.
 * - `follow` never freezes `auto`; only transitions to `focus_lost` if a saved preset measure disappeared.
 */
export function scopeSession(
  payload: CrystalBoxPayload,
  prior: ScopedReadingSession | null,
): ScopedReadingSession {
  const next = contextOf(payload);
  if (!prior) return { ...emptySession(), context: next };

  const prev = prior.context;
  const layoutUnchanged = sameLayout(prev, next);
  const presetUnchanged = prev.presetKey === next.presetKey;
  if (layoutUnchanged && presetUnchanged) return prior;

  // Sticky focus_lost: toggling comparison / filters / clock never silently clears an unresolved focus loss (A2 / S4).
  if (prior.phase === "focus_lost") {
    return { phase: "focus_lost", viewport: {}, context: next };
  }

  const retained = (key: string): boolean => {
    const nextSig = next.measures.get(key);
    if (nextSig?.scalar !== "number") return false;
    const prevSig = prev.measures.get(key);
    return !prevSig || sameOrigin(prevSig.origin, nextSig.origin);
  };

  // Detect lost saved preset measures even when server rewrote `view_spec.presentation` to `{ default_view: "table" }`.
  const presetLost =
    prev.presetOpening === "chart" &&
    prev.presetMeasures.length > 0 &&
    !prev.presetMeasures.every(retained) &&
    (presetUnchanged || next.presetKey === canonical({ default_view: "table" }));

  if (prior.phase === "follow") {
    if (presetLost) return { phase: "focus_lost", viewport: {}, context: next };
    return {
      phase: "follow",
      viewport: layoutUnchanged ? prior.viewport : {},
      context: next,
    };
  }

  // `prior.phase === "override"`
  const { mode, chart } = prior;

  if (chart.kind === "chart_fallback") {
    return {
      phase: "override",
      mode,
      chart: { kind: "chart_fallback" },
      viewport: {},
      context: next,
    };
  }

  if (chart.kind === "baseline") {
    if (presetLost && mode !== "table" && mode !== "kpi") {
      return { phase: "focus_lost", viewport: {}, context: next };
    }
    return {
      phase: "override",
      mode,
      chart: { kind: "baseline" },
      viewport: {},
      context: next,
    };
  }

  if (chart.kind === "comparison") {
    if (!retained(chart.measure)) {
      return mode === "table" || mode === "kpi"
        ? { phase: "override", mode, chart: { kind: "baseline" }, viewport: {}, context: next }
        : { phase: "focus_lost", viewport: {}, context: next };
    }
    const keepComparison =
      layoutUnchanged && next.deltaCapable && next.pairedKeys.includes(chart.measure);
    return {
      phase: "override",
      mode,
      chart: keepComparison ? chart : { kind: "baseline" },
      viewport: {},
      context: next,
    };
  }

  // `chart.kind === "selection"`
  const p = analyzeResult(payload);
  const { basket, form, overlay } = chart;
  const focusRetained = retained(basket.focus);
  const wasSingleFocus =
    form === "rank" || form === "matrix" || basket.layers.length === 1 || prev.singleMeasureOnly;

  // Reference safety (A2): losing the focused measure of a single-focus chart never silently promotes another measure.
  if (wasSingleFocus && !focusRetained) {
    return mode === "table" || mode === "kpi"
      ? { phase: "override", mode, chart: { kind: "baseline" }, viewport: {}, context: next }
      : { phase: "focus_lost", viewport: {}, context: next };
  }

  const retainedLayers = basket.layers.filter((l) => retained(l.measure));
  const compatible = filterCompatibleLayers(
    retainedLayers,
    focusRetained ? basket.focus : undefined,
    p,
  );
  if (compatible.length === 0) {
    return mode === "table" || mode === "kpi"
      ? { phase: "override", mode, chart: { kind: "baseline" }, viewport: {}, context: next }
      : { phase: "focus_lost", viewport: {}, context: next };
  }

  const shapeChanged = prev.multiClock !== next.multiClock || prev.dimCount !== next.dimCount;
  const nextLayers = (
    shapeChanged ? compatible.map(({ measure }) => ({ measure })) : compatible
  ) as [PlotLayer, ...PlotLayer[]];
  const nextUniform = shapeChanged ? undefined : basket.uniformMark;
  const nextForm = shapeChanged ? releaseIncompatibleForm(form, p) : form;
  const nextBasket = makeBasket(
    nextLayers,
    focusRetained ? basket.focus : nextLayers[0].measure,
    nextUniform,
    payload.primary_measure,
  );
  const keepOverlay =
    layoutUnchanged && next.deltaCapable && next.pairedKeys.includes(nextBasket.focus);

  return {
    phase: "override",
    mode,
    chart: {
      kind: "selection",
      basket: nextBasket,
      ...(nextForm && { form: nextForm }),
      ...(keepOverlay && overlay && { overlay }),
    },
    viewport: {},
    context: next,
  };
}
