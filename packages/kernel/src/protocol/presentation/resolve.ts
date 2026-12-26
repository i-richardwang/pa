import { canonical } from "../schema_primitives.ts";
import { own, type OutputColumn } from "../types.ts";
import {
  analyzeResult,
  capabilitiesOf,
  everyMeasureHasReading,
  isMultiClockStructure,
  profileForTargetClock,
  semanticDimensions,
  type PresentationCapabilities,
  type ResultProfile,
} from "./profile.ts";
import {
  createDeltaIndex,
  projectPlot,
  type DeltaRowIndex,
  type InsufficientDataReason,
  type PresentationDelta,
  type ProjectedPlot,
} from "./project.ts";
import {
  orderedMeasureCandidates,
  recommendOpening,
  recommendPlotForMeasures,
} from "./recommend.ts";
import {
  DEFAULT_TOP_CATEGORIES,
  MAX_GROUPED_BAR_CATEGORIES,
  MAX_MULTI_MEASURES,
  MAX_VALUE_AXES,
  normalizePresentation,
  plotSpecFromResolved,
  unitCount,
  type PlotSpec,
  type PresentationPayload,
  type ResolvedPlot,
  type ResolvePresentationOptions,
  type ViewPresentation,
} from "./spec.ts";
import {
  validateBareChart,
  validatePlot,
  type PlotValidationResult,
  type PresentationErrorCode,
} from "./validate.ts";

export type PresentationVerdict =
  | {
      status: "ok";
      mode: "chart";
      plot: ResolvedPlot;
      spec: PlotSpec;
      projection: ProjectedPlot;
      explicit: boolean;
      summary: string;
    }
  | {
      status: "ok";
      mode: "table" | "kpi";
      explicit: boolean;
      summary: string;
    }
  | {
      status: "insufficient_data";
      reason: InsufficientDataReason;
      message: string;
      requested: ViewPresentation;
      fallback: "empty" | "table";
      plot?: ResolvedPlot;
      spec?: PlotSpec;
      projection?: ProjectedPlot;
    }
  | {
      status: "invalid";
      code: PresentationErrorCode;
      message: string;
      suggestion: string;
      disposition: "retry_with_fix" | "ask_user";
    };

export interface PresentationResolution {
  capabilities: PresentationCapabilities;
  verdict: PresentationVerdict;
}

function summarizeChart(
  plot: ResolvedPlot,
  colByKey: Readonly<Record<string, OutputColumn>>,
  dims: readonly OutputColumn[],
  isMultiClock: boolean,
): string {
  const titleOf = (key: string) => own(colByKey, key)?.title ?? key;
  if (plot.kind === "matrix") return `透视矩阵（${titleOf(plot.measure)}）`;
  if (plot.kind === "rank") {
    const name = titleOf(plot.measure);
    return plot.value === "delta" ? `排行条（${name} · 差值）` : `排行条（${name}）`;
  }
  const marks = new Set(plot.layers.map((l) => l.mark));
  const kindLabel =
    marks.size === 1
      ? marks.has("line")
        ? "折线图"
        : marks.has("bar")
          ? "柱状图"
          : "点图"
      : marks.has("bar") && marks.has("line")
        ? "柱线组合图"
        : marks.has("bar") && marks.has("point")
          ? "柱点组合图"
          : "组合图";
  const names = plot.layers.map((l) => titleOf(l.measure)).join("、");
  if (dims.length > 0 && (!isMultiClock || dims.length === 1)) {
    const axisLabel = dims.map((d) => d.title).join(" / ");
    return `${kindLabel}（${axisLabel} × ${names}）`;
  }
  return `${kindLabel}（${names}）`;
}

/** Human-readable chart summary for a resolved plot over `payload`. */
export function summarizeResolvedPlot(
  payload: Pick<PresentationPayload, "columns" | "rows" | "meta">,
  plot: ResolvedPlot,
): string {
  const colByKey: Record<string, OutputColumn> = Object.fromEntries(
    payload.columns.map((c) => [c.key, c]),
  );
  const dims = semanticDimensions(payload.columns, payload.rows);
  return summarizeChart(plot, colByKey, dims, isMultiClockStructure(payload));
}

function invalid(
  code: PresentationErrorCode,
  message: string,
  suggestion: string,
  disposition: "retry_with_fix" | "ask_user",
): PresentationVerdict {
  return { status: "invalid", code, message, suggestion, disposition };
}

function insufficient(
  reason: InsufficientDataReason,
  message: string,
  requested: ViewPresentation,
  fallback: "empty" | "table",
  plot?: ResolvedPlot,
  spec?: PlotSpec,
  projection?: ProjectedPlot,
): PresentationVerdict {
  return {
    status: "insufficient_data",
    reason,
    message,
    requested,
    fallback,
    ...(plot && { plot, spec: spec ?? plotSpecFromResolved(plot, true) }),
    ...(projection && { projection }),
  };
}

function insufficientFromProjection(
  profile: ResultProfile,
  payload: PresentationPayload,
  plot: ResolvedPlot,
  spec: PlotSpec,
  projection: ProjectedPlot,
  requested: ViewPresentation,
): PresentationVerdict | undefined {
  const reason = projection.undrawable;
  if (!reason) return undefined;

  if (reason === "empty") {
    return insufficient(
      "empty",
      "当前结果为空（0 行），暂无数据成图",
      requested,
      "empty",
      plot,
      spec,
      projection,
    );
  }
  if (reason === "one_clock") {
    return insufficient(
      "one_clock",
      "所选指标仅在 1 个观察时点有可用数值，至少需要 2 个时点才能绘制趋势图",
      requested,
      "table",
      plot,
      spec,
      projection,
    );
  }
  if (projection.kind === "categorical" && plot.kind === "rank" && plot.value === "delta") {
    if (!profile.compared) {
      return insufficient(
        "no_readings",
        payload.comparison?.note ??
          "所选指标在当前对照中没有可用的差值读数（为空或受最小样本量保护）",
        requested,
        "table",
        plot,
        spec,
        projection,
      );
    }
    return insufficient(
      "no_readings",
      projection.hiddenReadings
        ? `前 ${DEFAULT_TOP_CATEGORIES} 项没有可用的差值读数，可展开全部 ${projection.totalCategories} 项查看`
        : "所选指标在当前对照中没有可用的差值读数（为空或受最小样本量保护）",
      requested,
      "table",
      plot,
      spec,
      projection,
    );
  }
  if (projection.kind === "categorical" && projection.hiddenReadings) {
    return insufficient(
      "no_readings",
      `前 ${DEFAULT_TOP_CATEGORIES} 项没有可用数值，可展开全部 ${projection.totalCategories} 项查看`,
      requested,
      "table",
      plot,
      spec,
      projection,
    );
  }
  return insufficient(
    "no_readings",
    "所选指标在当前结果中没有可用数值（全为空或受最小样本量保护）",
    requested,
    "table",
    plot,
    spec,
    projection,
  );
}

function okChart(
  profile: ResultProfile,
  plot: ResolvedPlot,
  spec: PlotSpec,
  projection: ProjectedPlot,
  explicit: boolean,
): PresentationVerdict {
  return {
    status: "ok",
    mode: "chart",
    plot,
    spec,
    projection,
    explicit,
    summary: summarizeChart(plot, profile.colByKey, profile.dimensions, profile.isMultiClock),
  };
}

type ProjectFn = (plot: ResolvedPlot, options?: ResolvePresentationOptions) => ProjectedPlot;

function resolvePresentationWithProfile(
  payload: PresentationPayload,
  profile: ResultProfile,
  capabilities: PresentationCapabilities,
  presentation?: ViewPresentation,
  options?: ResolvePresentationOptions,
  project?: ProjectFn,
): PresentationResolution {
  const projectWith = project ?? ((plot, opts) => projectPlot(profile, payload, plot, opts));
  const requested = presentation ?? payload.view_spec.presentation;

  // 1. Explicit `plot` declaration
  if (requested?.plot) {
    const validated = validatePlot(profile, requested.plot);
    if (!validated.ok) {
      return {
        capabilities,
        verdict: invalid(
          validated.code,
          validated.message,
          validated.suggestion,
          validated.disposition,
        ),
      };
    }
    const resolvedPlot = validated.plot;
    const spec = normalizePresentation({ plot: requested.plot })!.plot!;

    if (requested.default_view === "table") {
      return {
        capabilities,
        verdict: { status: "ok", mode: "table", explicit: true, summary: "表格" },
      };
    }
    if (requested.default_view === "kpi") {
      if (profile.rowCount === 0) {
        const projection = projectWith(resolvedPlot, options);
        return {
          capabilities,
          verdict: insufficient(
            "empty",
            "当前结果为空（0 行）",
            requested,
            "empty",
            resolvedPlot,
            spec,
            projection,
          ),
        };
      }
      return {
        capabilities,
        verdict: { status: "ok", mode: "kpi", explicit: true, summary: "指标卡" },
      };
    }

    const projection = projectWith(resolvedPlot, options);
    const gap = insufficientFromProjection(
      profile,
      payload,
      resolvedPlot,
      spec,
      projection,
      requested,
    );
    if (gap) return { capabilities, verdict: gap };
    return { capabilities, verdict: okChart(profile, resolvedPlot, spec, projection, true) };
  }

  // 2. Explicit `default_view` without `plot`
  if (requested?.default_view === "table") {
    return {
      capabilities,
      verdict: { status: "ok", mode: "table", explicit: true, summary: "表格" },
    };
  }
  if (requested?.default_view === "kpi") {
    if (profile.allMeasures.length === 0) {
      return {
        capabilities,
        verdict: invalid(
          "MEASURE_NOT_NUMERIC",
          "当前结果没有指标列，无法展示为指标卡",
          "请改用表格展示",
          "retry_with_fix",
        ),
      };
    }
    if (profile.rowCount === 0) {
      return {
        capabilities,
        verdict: insufficient("empty", "当前结果为空（0 行）", requested, "empty"),
      };
    }
    return {
      capabilities,
      verdict: { status: "ok", mode: "kpi", explicit: true, summary: "指标卡" },
    };
  }
  if (requested?.default_view === "chart") {
    const validated = validateBareChart(profile);
    if (!validated.ok) {
      return {
        capabilities,
        verdict: invalid(
          validated.code,
          validated.message,
          validated.suggestion,
          validated.disposition,
        ),
      };
    }
    const keys = profile.numericMeasures.map((m) => m.key);
    const resolvedPlot = validated.plot;
    const spec = plotSpecFromResolved(resolvedPlot, true);

    const projection = projectWith(resolvedPlot, options);
    const gap = insufficientFromProjection(
      profile,
      payload,
      resolvedPlot,
      spec,
      projection,
      requested,
    );
    if (gap) return { capabilities, verdict: gap };

    if (keys.length > 1 && !everyMeasureHasReading(payload.rows, keys)) {
      return {
        capabilities,
        verdict: insufficient(
          "no_readings",
          "部分指标在当前结果中没有可用数值，无法完整绘制全部指标",
          requested,
          "table",
          resolvedPlot,
          spec,
          projection,
        ),
      };
    }

    return { capabilities, verdict: okChart(profile, resolvedPlot, spec, projection, true) };
  }

  // 3. Automatic mode (no plot, default_view omitted or "auto")
  const opening = recommendOpening(profile, payload);
  if (opening.kind === "empty") {
    return {
      capabilities,
      verdict: insufficient("empty", "当前结果为空（0 行）", requested ?? {}, "empty"),
    };
  }
  if (opening.kind === "kpi") {
    return {
      capabilities,
      verdict: { status: "ok", mode: "kpi", explicit: false, summary: "指标卡" },
    };
  }
  if (opening.kind === "chart") {
    const validated = validatePlot(profile, opening.plot);
    if (validated.ok) {
      const projection = projectWith(validated.plot, options);
      if (!projection.undrawable) {
        const spec = plotSpecFromResolved(validated.plot, true);
        return { capabilities, verdict: okChart(profile, validated.plot, spec, projection, false) };
      }
    }
  }
  return {
    capabilities,
    verdict: { status: "ok", mode: "table", explicit: false, summary: "表格" },
  };
}

/** Whether a projection with insufficient visible readings can recover by expanding its window. */
export function hasWindowRecovery(projection: ProjectedPlot | undefined): boolean {
  if (!projection) return false;
  if (projection.kind === "categorical") return Boolean(projection.hiddenReadings);
  if (projection.kind === "grouped_trend") return projection.crowded;
  return false;
}

function projectionCacheKey(plot: ResolvedPlot, options?: ResolvePresentationOptions): string {
  const target =
    plot.kind === "series"
      ? `s:${plot.layers.map((l) => l.measure).join(",")}`
      : plot.kind === "rank"
        ? `r:${plot.measure}:${plot.value}`
        : `m:${plot.measure}`;
  const showAll = options?.showAllCategories ? "1" : "0";
  const series = options?.selectedSeries ? options.selectedSeries.join("\u001f") : "";
  return `${target}|${showAll}|${series}`;
}

export interface PresentationContext<
  P extends PresentationPayload = PresentationPayload,
  D extends PresentationDelta = PresentationDelta,
> {
  readonly payload: P;
  readonly profile: ResultProfile;
  readonly capabilities: PresentationCapabilities;
  /** Lazy comparison delta index created at most once for `payload`. */
  deltaIndex(): DeltaRowIndex<D>;
  /** Memoized `projectPlot` sharing row projections across bar/line mark switches. */
  project(plot: ResolvedPlot, options?: ResolvePresentationOptions): ProjectedPlot;
  /** Memoized `resolvePresentation` over the bound `profile`. */
  resolve(
    presentation?: ViewPresentation,
    options?: ResolvePresentationOptions,
  ): PresentationResolution;
  /** Memoized `resolveChartDefault` over the bound `profile`. */
  chartDefault(options?: ResolvePresentationOptions): PresentationResolution;
  /** Structural single-sided profile for a target clock topology. */
  targetProfile(targetMultiClock: boolean): ResultProfile;
  /** Validates a `PlotSpec` structurally against a single-sided target clock topology. */
  validateForClock(plot: PlotSpec, targetMultiClock: boolean): PlotValidationResult;
}

function resolveChartDefaultWithContext(
  payload: PresentationPayload,
  profile: ResultProfile,
  capabilities: PresentationCapabilities,
  resolveWith: (
    presentation?: ViewPresentation,
    options?: ResolvePresentationOptions,
  ) => PresentationResolution,
  options?: ResolvePresentationOptions,
): PresentationResolution {
  if (profile.numericMeasures.length === 0 || capabilities.kinds.length === 0) {
    return resolveWith({ default_view: "chart" }, options);
  }

  let bestFallback: PresentationResolution | undefined;
  const rememberFallback = (res: PresentationResolution, prefer = false) => {
    if (res.verdict.status !== "insufficient_data" || res.verdict.reason === "empty") return;
    if (!bestFallback || prefer) bestFallback = res;
  };

  // 1. Try all numeric measures together when they fit cleanly without hiding columns.
  if (
    profile.numericMeasures.length > 1 &&
    profile.numericMeasures.length === profile.allMeasures.length &&
    !profile.singleMeasureOnly &&
    profile.supportsSeries &&
    profile.numericMeasures.length <= MAX_MULTI_MEASURES &&
    unitCount(profile.numericMeasures) <= MAX_VALUE_AXES &&
    (profile.isMultiClock || profile.rowCount <= MAX_GROUPED_BAR_CATEGORIES)
  ) {
    const full = resolveWith({ default_view: "chart" }, options);
    if (full.verdict.status === "ok" && full.verdict.mode === "chart") return full;
    if (full.verdict.status === "insufficient_data" && full.verdict.reason === "empty") return full;
    if (full.verdict.status === "insufficient_data" && hasWindowRecovery(full.verdict.projection)) {
      rememberFallback(full, true);
    }
  }

  // 2. Try single measures in priority order: primary_measure first, then remaining numeric columns.
  const candidates = orderedMeasureCandidates(profile, payload.primary_measure);
  for (const [index, candidate] of candidates.entries()) {
    const plot = recommendPlotForMeasures(profile, [candidate.key]);
    if (!plot) continue;
    const res = resolveWith({ default_view: "chart", plot }, options);
    if (res.verdict.status === "ok" && res.verdict.mode === "chart") return res;
    if (res.verdict.status === "insufficient_data") {
      const isPrimary = index === 0 && candidate.key === payload.primary_measure;
      rememberFallback(res, isPrimary && !bestFallback);
    }
  }

  if (bestFallback) return bestFallback;

  const fallbackPlot = recommendPlotForMeasures(profile, [candidates[0]!.key]);
  if (fallbackPlot) {
    return resolveWith({ default_view: "chart", plot: fallbackPlot }, options);
  }
  return resolveWith({ default_view: "chart" }, options);
}

/**
 * Creates a single-pass protocol resolution context bound to `payload`.
 * Analyzes `payload` once, builds comparison delta indices lazily at most once, and memoizes
 * projections and verdicts across menu/entry previews so probing never re-scans large tables.
 */
export function createPresentationContext<
  P extends PresentationPayload,
  D extends PresentationDelta = NonNullable<NonNullable<P["comparison"]>["deltas"]>[number],
>(payload: P): PresentationContext<P, D> {
  const profile = analyzeResult(payload);
  const capabilities = capabilitiesOf(profile);
  let lazyDelta: DeltaRowIndex<D> | undefined;
  const projectCache = new Map<string, ProjectedPlot>();
  const resolveCache = new Map<string, PresentationResolution>();
  const defaultCache = new Map<string, PresentationResolution>();
  const clockProfiles = new Map<boolean, ResultProfile>();

  const deltaIndex = (): DeltaRowIndex<D> => {
    if (!lazyDelta) {
      lazyDelta = createDeltaIndex<D>(
        payload as Pick<PresentationPayload, "columns" | "rows"> & {
          comparison?: { deltas?: readonly D[] };
        },
      );
    }
    return lazyDelta;
  };

  const project = (plot: ResolvedPlot, options?: ResolvePresentationOptions): ProjectedPlot => {
    const key = projectionCacheKey(plot, options);
    const cached = projectCache.get(key);
    if (cached) return cached;
    const result = projectPlot(profile, payload, plot, options, deltaIndex());
    projectCache.set(key, result);
    return result;
  };

  const resolve = (
    presentation?: ViewPresentation,
    options?: ResolvePresentationOptions,
  ): PresentationResolution => {
    const key = canonical([presentation ?? null, options ?? null]);
    const cached = resolveCache.get(key);
    if (cached) return cached;
    const result = resolvePresentationWithProfile(
      payload,
      profile,
      capabilities,
      presentation,
      options,
      project,
    );
    resolveCache.set(key, result);
    return result;
  };

  const chartDefault = (options?: ResolvePresentationOptions): PresentationResolution => {
    const key = canonical(options ?? null);
    const cached = defaultCache.get(key);
    if (cached) return cached;
    const result = resolveChartDefaultWithContext(payload, profile, capabilities, resolve, options);
    defaultCache.set(key, result);
    return result;
  };

  const targetProfile = (targetMultiClock: boolean): ResultProfile => {
    let cached = clockProfiles.get(targetMultiClock);
    if (!cached) {
      cached = profileForTargetClock(profile, targetMultiClock);
      clockProfiles.set(targetMultiClock, cached);
    }
    return cached;
  };

  const validateForClock = (plot: PlotSpec, targetMultiClock: boolean): PlotValidationResult =>
    validatePlot(targetProfile(targetMultiClock), plot);

  return {
    payload,
    profile,
    capabilities,
    deltaIndex,
    project,
    resolve,
    chartDefault,
    targetProfile,
    validateForClock,
  };
}

/**
 * Shared pure-function presentation resolver and validator for both backend tools and frontend UI.
 * Distinguishes valid charts/tables/KPIs, valid requests with insufficient runtime data, and
 * invalid explicit requests that cannot be faithfully drawn.
 */
export function resolvePresentation(
  payload: PresentationPayload,
  presentation?: ViewPresentation,
  options?: ResolvePresentationOptions,
): PresentationResolution {
  const ctx = createPresentationContext(payload);
  return ctx.resolve(presentation, options);
}

/**
 * Resolves the preferred chart presentation when switching from table mode to chart mode in one
 * call: tries all numeric measures together first when cleanly plottable, then `primary_measure`,
 * then the first drawable single measure.
 */
export function resolveChartDefault(
  payload: PresentationPayload,
  options?: ResolvePresentationOptions,
): PresentationResolution {
  const ctx = createPresentationContext(payload);
  return ctx.chartDefault(options);
}
