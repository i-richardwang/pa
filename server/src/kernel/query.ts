import {
  type AlignedComparison,
  type AnalysisUnit,
  applyViewFilterPatch,
  type BusinessComparison,
  ordersComparison,
  clockRangeLabel,
  canonical,
  columnSource,
  diagnostic,
  frameOfView,
  frameToViewSpec,
  KernelError,
  parseClockShorthand,
  resolveArtifactClock,
  shiftComparisonClock,
  transformFrame,
  unwrapJsonInput,
  NULL_FILTER_HINT,
  ViewFilterSchema,
  ViewMetricRefSchema,
  type ClockSpec,
  type CardHostContext,
  type ComposedView,
  type CrystalBoxPayload,
  type QueryComparison,
  type QueryFramePatch,
  type ViewMetricRef,
  type ViewPresentation,
  type ViewSpec,
} from "@pa/kernel";
import type { z } from "zod";
import { compareRuns, compareView, type ProjectedCard } from "./card_projection.ts";
import { rejectArchivedMetric, requireMetric } from "./discovery.ts";
import {
  type CardResult,
  type metricItemInput,
  type queryFilterInput,
  type queryInput,
  querySliceInput,
} from "./inputs.ts";
import { compileAggregateMetric, compileInlineMetric } from "./metric_definition.ts";
import { versionChanges } from "./metric_reading.ts";
import {
  assertArchivedReplayAllowed,
  type RequestContext,
  withLocalUnits,
} from "./request_context.ts";
import { frozenClock, newViewId, prepareView } from "./views.ts";

type Query = z.infer<typeof queryInput>;

function invalid(message: string): never {
  throw new KernelError([
    diagnostic("PARAM_INVALID", "", message, "请用 catalog 核对视图、指标及其版本"),
  ]);
}
function parseMetricItem(
  ctx: RequestContext,
  m: z.infer<typeof metricItemInput>,
  compiledLocals: AnalysisUnit[],
): ViewMetricRef {
  if (typeof m === "string") {
    const local = ctx.localUnits.has(m);
    return ViewMetricRefSchema.parse({ unit_id: m, ...(local && { local: true }) });
  }
  if ("inline" in m) {
    const unit = compileInlineMetric(ctx, m.inline);
    compiledLocals.push(unit);
    return ViewMetricRefSchema.parse({
      unit_id: unit.id,
      version: unit.version,
      local: true,
      ...(m.as !== undefined && { as: m.as }),
      ...(m.params !== undefined && { params: m.params }),
      ...(m.measures !== undefined && { measures: m.measures }),
    });
  }
  if ("aggregate" in m) {
    const unit = compileAggregateMetric(ctx, m.aggregate);
    compiledLocals.push(unit);
    return ViewMetricRefSchema.parse({
      unit_id: unit.id,
      version: unit.version,
      local: true,
      ...(m.as !== undefined && { as: m.as }),
      ...(m.params !== undefined && { params: m.params }),
      ...(m.measures !== undefined && { measures: m.measures }),
    });
  }
  const unitId = m.unit_id;
  const local = m.local === true || ctx.localUnits.has(unitId);
  return ViewMetricRefSchema.parse({
    unit_id: unitId,
    ...(m.version !== undefined && { version: m.version }),
    ...(local && { local: true }),
    ...(m.as !== undefined && { as: m.as }),
    ...(m.params !== undefined && { params: m.params }),
    ...(m.measures !== undefined && { measures: m.measures }),
  });
}

function parseFilter(f: z.infer<typeof queryFilterInput>) {
  const op = f.op ?? ("values" in f ? "in" : "eq");
  const parsed = ViewFilterSchema.safeParse({ ...f, op });
  if (!parsed.success)
    invalid(
      `筛选条件「${f.column}」不合法：${
        parsed.error.issues.some((issue) => issue.message === NULL_FILTER_HINT)
          ? NULL_FILTER_HINT
          : "比较传 value，集合传 values，判空无需值"
      }`,
    );
  return parsed.data;
}

const TITLE_METRICS = 2;

function metricTitle(titles: string[], composed?: ComposedView) {
  const names = new Set<string>();
  const labels = new Map(composed?.reading.measures.map((m) => [m.key, m.title]));
  for (const title of new Set(titles)) {
    const calls = composed?.parts.filter((part) => part.unit.title === title) ?? [];
    const variants = new Set(calls.map((part) => labels.get(part.id) ?? title));
    if (variants.size > 1) for (const label of variants) names.add(label);
    else names.add(title);
  }
  const named = [...names].slice(0, TITLE_METRICS).join("、");
  return names.size > TITLE_METRICS ? `${named} 等 ${names.size} 项` : named;
}

/** An edit names a call by metric and alias. Without an exact match, only a unique call is implicit. */
function metricRefs(ctx: RequestContext, input: Query, source?: ComposedView) {
  let retained = false;
  let added = false;
  const compiledLocals: AnalysisUnit[] = [];
  const sharedForeign = Boolean(ctx.artifactId);
  // Newly authored inline/aggregate formulas always compile against the caller's own registry,
  // empty local overlay and full archivedPersonal set (preserving publication, policy and scope).
  const authorCtx: RequestContext = {
    ...ctx,
    registry: ctx.ownRegistry,
    localUnits: new Map(),
    archivedReplayRefs: undefined,
  };
  const entries = input.metrics
    ?.map((item) => {
      const isAuthoredLocal = typeof item === "object" && ("inline" in item || "aggregate" in item);
      const ref = parseMetricItem(isAuthoredLocal ? authorCtx : ctx, item, compiledLocals);
      return { ref, isAuthoredLocal };
    })
    .map(({ ref, isAuthoredLocal }) => {
      const matches = source?.view_spec.metrics.filter((m) => m.unit_id === ref.unit_id) ?? [];
      if (matches.length) retained = true;
      let previous = matches.find((m) => m.as === ref.as);
      if (!previous && !ref.as) {
        if (matches.length > 1)
          throw new KernelError([
            diagnostic(
              "PARAM_INVALID",
              "",
              `「${ref.unit_id}」在视图中有多个别名（${matches.map((m) => m.as).join("、")}）`,
              "请确认要保留哪一列，用 as 指定其别名。另加一列请使用新别名。",
              "ask_user",
            ),
          ]);
        previous = matches[0];
      }
      if (!previous) {
        if (sharedForeign && !isAuthoredLocal) {
          if (
            ref.local ||
            ctx.localUnits.has(ref.unit_id) ||
            !ctx.ownRegistry.resolve(ref.unit_id, ref.version)
          ) {
            throw new KernelError([
              diagnostic(
                "REFERENCE_UNKNOWN",
                "",
                `找不到指标「${ref.unit_id}」`,
                "请核对指标标识和版本",
              ),
            ]);
          }
        }
        added = true;
        return { ref, retainedFromSource: false };
      }
      if (sharedForeign && !isAuthoredLocal) {
        const callerOwns =
          !previous.local &&
          !ctx.localUnits.has(previous.unit_id) &&
          ctx.ownRegistry.resolve(previous.unit_id, previous.version) !== undefined;
        if (!callerOwns) {
          if (
            ref.version !== undefined &&
            previous.version !== undefined &&
            ref.version !== previous.version
          ) {
            throw new KernelError([
              diagnostic(
                "REFERENCE_UNKNOWN",
                "",
                `找不到指标「${ref.unit_id}」的版本 ${ref.version}`,
                "请核对指标标识和版本",
              ),
            ]);
          }
          const merged = {
            ...previous,
            ...ref,
            ...(previous.version !== undefined && { version: previous.version }),
            ...(ref.params && { params: { ...previous.params, ...ref.params } }),
          };
          return {
            ref: merged,
            retainedFromSource:
              merged.unit_id === previous.unit_id &&
              merged.version === previous.version &&
              merged.as === previous.as &&
              Boolean(merged.local) === Boolean(previous.local),
          };
        }
      }
      const merged = {
        ...previous,
        ...ref,
        ...(ref.params && { params: { ...previous.params, ...ref.params } }),
      };
      return {
        ref: merged,
        retainedFromSource:
          !isAuthoredLocal &&
          merged.unit_id === previous.unit_id &&
          merged.version === previous.version &&
          merged.as === previous.as &&
          Boolean(merged.local) === Boolean(previous.local),
      };
    });
  const metrics = entries?.map((entry) => entry.ref);
  // A new column must align to the rows already on screen, including intrinsic axes omitted
  // from view_spec.group_by. Each metric binds only the keys it still needs, regardless of order.
  const group_by =
    source && metrics && metrics.length > 1 && retained && added
      ? source.columns.filter((c) => c.role === "dimension").map((c) => c.key)
      : undefined;
  return { ctx: withLocalUnits(ctx, compiledLocals), entries, metrics, group_by };
}

/** Submitting the current defaults from a card must not pin them on a view that follows the metric. */
function keepImplicitArguments(source: ComposedView, metrics: ViewSpec["metrics"]) {
  for (const ref of metrics) {
    if (!ref.params) continue;
    const previous = source.parts.find(
      ({ ref: m }) => m.unit_id === ref.unit_id && m.as === ref.as && m.version === ref.version,
    );
    if (!previous) continue;
    const explicit = previous.ref.params;
    for (const { name, default: preset } of previous.unit.params) {
      if (!Object.hasOwn(ref.params, name)) continue;
      // Null clears an override. Storing the current default would pin it on future runs.
      const reset = ref.params[name] === null && preset != null;
      if (
        reset ||
        (!Object.hasOwn(explicit ?? {}, name) &&
          canonical(ref.params[name]) === canonical(previous.checked.params[name]))
      )
        delete ref.params[name];
    }
    if (!Object.keys(ref.params).length) delete ref.params;
  }
}

export interface QueryOptions {
  /** Also describe what the card's query controls may offer its viewer. */
  hostContext?: boolean;
  rerun?: boolean;
  /** True when `compare_to` was inherited from a prior card rather than passed explicitly. */
  inheritedComparison?: boolean;
  title?: string;
  /** Arguments for the metric that yields the column `measure`, or for the view's only one. */
  params?: Record<string, unknown>;
  measure?: string;
  certifiedOnly?: boolean;
}

function parseQueryClock(raw: unknown) {
  return parseClockShorthand(
    typeof raw === "string" && /^\s*[[{"]/.test(raw) ? unwrapJsonInput(raw, "clock") : raw,
  );
}

export function resolveFixedClock(raw: unknown): ClockSpec {
  const parsed = parseQueryClock(raw);
  if (parsed.kind === "trailing")
    throw new KernelError([
      diagnostic(
        "CLOCK_INVALID",
        "",
        "此处不支持相对尾随时钟",
        "请使用 latest、固定时点、时点数组或明确的时间范围",
      ),
    ]);
  return parsed.clock;
}

/**
 * What a query's `params` set on `metrics`: arguments of the metric that yields the column
 * `measure` of `base`, or of the only one.
 */
function argumentsOf(
  metrics: ViewSpec["metrics"],
  base: ComposedView | undefined,
  { params = {}, measure }: QueryOptions,
): QueryFramePatch["args"] {
  let metric = 0;
  if (measure !== undefined) {
    const source = base && columnSource(base, measure);
    const index =
      source &&
      metrics.findIndex((ref) => ref.unit_id === source.ref.unit_id && ref.as === source.ref.as);
    if (index === undefined || index < 0)
      invalid(`结果中没有指标列「${measure}」，无法为它设置参数`);
    metric = index;
  } else if (metrics.length > 1 && Object.keys(params).length)
    invalid("视图含多个指标，请用 measure 指明 params 属于哪个指标列");
  return Object.keys(params).length ? { metric, values: params } : undefined;
}

function businessComparison(input: Query["compare_to"]): BusinessComparison | null | undefined {
  if (input === undefined || input === null || input === "yoy" || input === "mom") return input;
  if (typeof input === "string" || input.metrics) return null;
  if (input.shift !== undefined) return { shift: input.shift };
  if (input.clock === undefined && !input.filters && input.org_scope === undefined)
    invalid("对照请指定 clock、filters 或 org_scope，取消对照请传 compare_to: null");
  const clock = input.clock === undefined ? undefined : resolveFixedClock(input.clock);
  if (clock?.kind === "latest") invalid("固定对照请指定具体时点；动态对照请用 yoy、mom 或 shift");
  return {
    ...(clock && { clock }),
    ...(input.filters && { filters: input.filters.map(parseFilter) }),
    ...(input.org_scope !== undefined && { org_scope: input.org_scope }),
  };
}

function resolveFilters(
  input: Query["filters"],
  source?: ComposedView,
): QueryFramePatch["filters"] {
  if (input === undefined || input === null) return input;
  if (Array.isArray(input)) return input.map(parseFilter);
  if (!source)
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "filters",
        "增量筛选（{ add, remove }）仅用于基于 from 的续查",
        "新查询请直接传筛选条件数组，续查时请同时传入 from",
      ),
    ]);
  const patched = applyViewFilterPatch(source.view_spec.filters ?? [], {
    remove: input.remove,
    add: input.add?.map(parseFilter),
  });
  if (!patched.ok) {
    if (patched.kind === "missing_remove") {
      const available = patched.existing_columns.length
        ? `当前已有筛选列：${patched.existing_columns.join("、")}`
        : "原查询当前没有筛选条件";
      throw new KernelError([
        diagnostic(
          "PARAM_INVALID",
          "filters",
          `filters.remove 中的列「${patched.missing.join("、")}」不在原查询的筛选条件中（${available}）`,
          patched.existing_columns.length
            ? `请从已有筛选列（${patched.existing_columns.join("、")}）中核对列名，或省略 remove 直接用 add 追加新条件`
            : "原查询没有筛选条件，无需传 remove，直接传 filters 数组或 { add } 即可",
        ),
      ]);
    }
    throw new KernelError([
      diagnostic(
        "PARAM_INVALID",
        "filters",
        `「${patched.column}」的筛选条件互相冲突，无法同时满足`,
        `若要替换「${patched.column}」的条件，请同时传 remove: ["${patched.column}"] 与 add，或直接传完整筛选数组`,
      ),
    ]);
  }
  return patched.filters;
}

/** The view a query asks for: `base` under the query's edits, before anything composes it. */
function queryView(
  ctx: RequestContext,
  input: Query,
  source?: ComposedView,
  options: QueryOptions = {},
) {
  const base = source?.view_spec;
  const compare_to = businessComparison(input.compare_to);
  const clearRank =
    compare_to === null && input.sort === undefined && base?.sort?.some(ordersComparison);
  const rawSort = clearRank ? null : input.sort;
  const sort =
    rawSort === undefined || rawSort === null
      ? rawSort
      : (typeof rawSort === "string" ? [rawSort] : rawSort).map((s) =>
          typeof s === "string"
            ? {
                column: s.replace(/^[+-]/, ""),
                direction: s.startsWith("-") ? ("desc" as const) : ("asc" as const),
              }
            : s,
        );
  const parsed = parseQueryClock(input.clock ?? base?.clock ?? "latest");
  const previous = base && frameOfView(base);
  const edited = metricRefs(ctx, input, source);
  const queryCtx = edited.ctx;
  const metrics = edited.metrics;
  const refs = metrics ?? previous?.metrics;
  const checkedRefs =
    edited.entries ??
    (previous?.metrics ?? []).map((ref) => ({ ref, retainedFromSource: Boolean(source) }));
  assertArchivedReplayAllowed(queryCtx, checkedRefs, (id) => rejectArchivedMetric(queryCtx, id));
  const first = refs?.[0];
  const unit = first && queryCtx.registry.resolve(first.unit_id, first.version);
  if (options.certifiedOnly && (refs?.length !== 1 || unit?.status !== "certified"))
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "官方指标不存在", "请从当前工作区选择官方指标"),
    ]);
  const group_by = input.group_by === undefined ? edited.group_by : input.group_by;
  const frame = transformFrame(previous, {
    metrics,
    args: refs && argumentsOf(refs, source, options),
    group_by,
    filters: resolveFilters(input.filters, source),
    sort,
    compare_to,
    limit: clearRank && input.limit === undefined ? null : input.limit,
    org_scope: input.org_scope,
    clock: parsed.kind === "clock" ? parsed.clock : { kind: "latest" },
  });
  if (source) keepImplicitArguments(source, frame.metrics);
  const view = frameToViewSpec(frame, {
    id: newViewId(),
    title: options.title ?? unit?.title ?? frame.metrics[0]!.unit_id,
    presentation: input.presentation ?? base?.presentation,
  });
  const inherit = source && {
    source,
    origin: queryCtx.sourceView?.view,
    sort: input.sort === undefined,
    focus: input.presentation === undefined,
  };
  return { ctx: queryCtx, view, parsed, inherit, title: options.title };
}

function composeQueryView({ ctx, view, parsed, inherit, title }: ReturnType<typeof queryView>): {
  ctx: RequestContext;
  composed: ComposedView;
} {
  const clock =
    parsed.kind === "clock"
      ? parsed.clock
      : resolveArtifactClock(
          { mode: "relative", spec: parsed },
          prepareView(ctx, view, { kind: "latest" }, { inherit }).unit,
          ctx.registry,
          ctx.pkg.manifest,
        );
  const composed = prepareView(ctx, view, clock, { inherit });
  if (!title && composed.view_spec.id === view.id && composed.parts.length > 1)
    title = metricTitle(
      composed.parts.map(({ unit }) => unit.title),
      composed,
    );
  if (title) {
    composed.view_spec.title = title;
    composed.unit.title = title;
  }
  return { ctx, composed };
}

function prepareQuery(
  ctx: RequestContext,
  input: Query,
  base?: ComposedView,
  options?: QueryOptions,
) {
  return composeQueryView(queryView(ctx, input, base, options));
}

export function prepareQueryView(
  ctx: RequestContext,
  input: Query,
  base?: ComposedView,
  options?: QueryOptions,
): ComposedView {
  return prepareQuery(ctx, input, base, options).composed;
}

/** `prepareQuery` for the view a caller asked for by name, told to the runtime before it composes. */
function prepareAskedView(
  { asked }: Pick<QueryRuntime, "asked">,
  ctx: RequestContext,
  input: Query,
  base?: ComposedView,
  options?: QueryOptions,
) {
  const query = queryView(ctx, input, base, options);
  const { view, parsed } = query;
  asked(query.ctx, parsed.kind === "clock" ? { ...view, clock: parsed.clock } : view);
  return composeQueryView(query);
}

/** `view` with every derived metric replaced by the official one it was derived from. */
export function baselineView(ctx: RequestContext, view: ViewSpec): ViewSpec {
  const metrics = view.metrics.map((ref) => {
    const unit = ctx.registry.resolve(ref.unit_id, ref.version);
    if (unit?.status !== "derived" || !unit.lineage) return ref;
    const parent = requireMetric(ctx, unit.lineage.parent_id, unit.lineage.parent_version);
    if (parent.status !== "certified") invalid("这个指标没有可以对比的官方指标");
    const { params = {}, local: _, ...call } = ref;
    const shared = Object.entries(params).filter(([k]) => parent.params.some((p) => p.name === k));
    return {
      ...call,
      unit_id: parent.id,
      version: parent.version,
      ...(shared.length && { params: Object.fromEntries(shared) }),
    };
  });
  if (metrics.every((ref, i) => ref === view.metrics[i])) invalid("baseline 需要至少一个派生指标");
  return frameToViewSpec(
    transformFrame(frameOfView(view), { metrics, sort: [], limit: null, compare_to: null }),
    {
      id: newViewId(),
      title: metricTitle(
        metrics.map((m) => ctx.registry.resolve(m.unit_id, m.version)?.title ?? m.unit_id),
      ),
    },
  );
}

export type QueryResult = CardResult & {
  comparison?: QueryComparison;
  context?: CardHostContext;
  /** Set on a prior-run follow-up when live org grant differs from the recorded run. */
  scope_changed?: "preserved" | "recomputed";
};

/** The `compare_to` that compares an edited card the way `comparison` compared its source. */
export function replayedComparison(
  comparison?: Pick<QueryComparison, "kind" | "slice">,
): Query["compare_to"] {
  if (comparison?.kind === "yoy" || comparison?.kind === "mom" || comparison?.kind === "baseline")
    return comparison.kind;
  if (comparison?.kind !== "peer" || !comparison.slice) return undefined;
  const slice = querySliceInput.safeParse(comparison.slice);
  return slice.success ? slice.data : undefined;
}
/** A query's own run, plus what it was compared against when a comparison was asked for. */
export type ExecutedCard = ({ ok: true } & ProjectedCard) | Extract<CardResult, { ok: false }>;
type EvaluatedQuery =
  | (ProjectedCard & {
      ok: true;
      comparison?: AlignedComparison;
      reference?: ProjectedCard;
      presentation?: ViewPresentation;
    })
  | Extract<CardResult, { ok: false }>;

/** What one caller's query runs on; every member acts for that caller. */
export interface QueryRuntime {
  /** The context and base view the query starts from, on pinned or latest logic and data. */
  resolve: (latest: boolean) => Promise<{ ctx: RequestContext; view?: ComposedView }>;
  /** Told the view the caller asked for, before anything decides whether it may run. */
  asked: (ctx: RequestContext, view: ViewSpec) => void;
  /** Runs a composed view as an immutable run; an equal run of the caller is returned as is. */
  execute: (
    ctx: RequestContext,
    composed: ComposedView,
    activeScope?: ViewSpec["org_scope"],
  ) => Promise<ExecutedCard>;
  /** The verified run behind one of the caller's cards, without the comparison a card may carry. */
  reference: (cardId: string) => Promise<ProjectedCard>;
}

async function ran(
  { execute }: Pick<QueryRuntime, "execute">,
  ctx: RequestContext,
  composed: ComposedView,
  checkScope = false,
) {
  const result = await execute(
    ctx,
    composed,
    checkScope ? composed.view_spec.org_scope : undefined,
  );
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result;
}

export function referenceView(
  ctx: RequestContext,
  source: ComposedView,
  points: string[],
  kind: BusinessComparison,
) {
  const base = source.view_spec;
  const shifted =
    typeof kind === "string" || "shift" in kind
      ? shiftComparisonClock(points, kind, base.clock)
      : undefined;
  const slice = typeof kind === "object" && !("shift" in kind) ? kind : undefined;
  const clock =
    shifted?.clock ?? slice?.clock ?? frozenClock(base.clock ?? { kind: "latest" }, points);
  const view: ViewSpec = {
    ...base,
    id: newViewId(),
    clock,
    compare_to: undefined,
    sort: undefined,
    limit: undefined,
    presentation: undefined,
    filters: slice?.filters ?? base.filters,
    org_scope: slice?.org_scope === undefined ? base.org_scope : (slice.org_scope ?? undefined),
  };
  return { composed: prepareView(ctx, view, clock), point_pairs: shifted?.point_pairs };
}

export async function compareBusiness(
  runtime: Pick<QueryRuntime, "execute">,
  ctx: RequestContext,
  source: ComposedView,
  payload: CrystalBoxPayload,
  kind: BusinessComparison,
  checkScope = false,
) {
  const { composed, point_pairs } = referenceView(ctx, source, payload.meta.clock_points, kind);
  const reference = await ran(runtime, ctx, composed, checkScope);
  const comparison =
    typeof kind === "string"
      ? compareView(payload, reference.payload, kind, undefined, point_pairs)
      : compareRuns(payload, reference.payload, "peer", kind, point_pairs);
  if (comparison.structurally_incompatible && source.view_spec.sort?.some(ordersComparison))
    invalid(comparison.note ?? "两侧无法逐行对齐，不能按差值排序");
  return { reference, comparison };
}

/**
 * The comparison of a card whose reference period was refused with `error`. No reference ran, so it
 * names none, and it belongs to this reply alone: it is never recorded.
 */
export function unavailablePeriod(
  { meta, clock, title }: CrystalBoxPayload,
  kind: "yoy" | "mom",
  error: KernelError,
): QueryComparison {
  let reference: ClockSpec | undefined;
  try {
    reference = shiftComparisonClock(meta.clock_points, kind, clock).clock;
  } catch (shift) {
    if (!(shift instanceof KernelError)) throw shift;
  }
  const points =
    reference?.kind === "point"
      ? [String(reference.at)]
      : reference?.kind === "series"
        ? reference.points.map(String)
        : [];
  return {
    kind,
    current_label: clockRangeLabel(meta.clock_points) || title,
    reference_label: clockRangeLabel(points) || (kind === "yoy" ? "去年同期" : "上一期"),
    comparable: false,
    structurally_incompatible: true,
    note: `对照期无法计算：${error.diagnostics.map((d) => d.message).join("；")}`,
    formula: "current - reference",
    ...(reference && { reference_clock: reference }),
    reference_row_count: 0,
    measure_pairs: [],
    deltas: [],
    suppressed_delta_count: 0,
  };
}

/**
 * A saved view under its own pins against latest logic and data at the clock the pinned run
 * resolved to, so only logic and vintage can differ.
 */
export async function comparePinnedToLatest(
  runtime: QueryRuntime,
  input: Query = {},
  options?: QueryOptions,
) {
  input = { ...input, compare_to: "latest" };
  const saved = await runtime.resolve(false);
  const { ctx: savedCtx, composed: target } = prepareAskedView(
    runtime,
    saved.ctx,
    input,
    saved.view,
    options,
  );
  const checkScope = !!(input.metrics || input.org_scope);
  const pinned = await ran(
    runtime,
    savedCtx,
    prepareQueryView(savedCtx, { limit: null }, target),
    checkScope,
  );
  const live = await runtime.resolve(true);
  const clock = frozenClock(pinned.payload.clock, pinned.payload.meta.clock_points);
  const head = prepareQuery(live.ctx, { ...input, clock }, live.view, options);
  const latest = await ran(runtime, head.ctx, head.composed, checkScope);
  const diffs = versionChanges(savedCtx, target, head.composed);
  return {
    pinned,
    latest,
    comparison: compareView(latest.payload, pinned.payload, "latest", diffs),
    presentation: head.composed.view_spec.presentation,
  };
}

export async function evaluateQuery(
  runtime: QueryRuntime,
  input: Query,
  fromSaved: boolean,
  options?: QueryOptions,
): Promise<EvaluatedQuery> {
  const { resolve } = runtime;
  const kind = input.compare_to ?? undefined;
  if (kind === "latest" && !fromSaved) invalid("latest 对比须从已存视图发起");
  if (kind === "latest") {
    const { pinned, latest, comparison, presentation } = await comparePinnedToLatest(
      runtime,
      input,
      options,
    );
    return { ...latest, comparison, reference: pinned, presentation };
  }
  const { ctx, view } = await resolve(input.pin_mode === "latest");
  const { ctx: queryCtx, composed: target } = prepareAskedView(runtime, ctx, input, view, options);
  const presentation = target.view_spec.presentation;
  // Explicit scopes and metric edits must agree. Untouched saved scopes replay under the original clauses.
  const checkScope = !!(input.metrics || input.org_scope);
  const current = await ran(runtime, queryCtx, target, checkScope);
  const { payload } = current;
  if (target.view_spec.compare_to)
    return {
      ...current,
      presentation,
      ...(await compareBusiness(
        runtime,
        queryCtx,
        target,
        payload,
        target.view_spec.compare_to,
        !!input.metrics ||
          (typeof kind === "object" &&
            "org_scope" in kind &&
            !!kind.org_scope &&
            !options?.inheritedComparison),
      )),
    };
  if (!kind) return { ...current, presentation };
  let reference: ProjectedCard;
  const base = target.view_spec;
  if (kind === "baseline") {
    const hasDerived = base.metrics.some((ref) => {
      const u = queryCtx.registry.resolve(ref.unit_id, ref.version);
      return u?.status === "derived" && !!u.lineage;
    });
    if (!hasDerived && options?.inheritedComparison) {
      return { ...current, presentation };
    }
    reference = await ran(
      runtime,
      queryCtx,
      prepareView(queryCtx, baselineView(queryCtx, base), payload.clock),
      !options?.inheritedComparison || checkScope,
    );
  } else if (typeof kind === "string") {
    reference = await runtime.reference(kind);
  } else {
    if (kind.shift !== undefined) invalid("无效的时间偏移");
    const { shift: _, ...slice } = kind;
    const peer = prepareQuery(queryCtx, { ...slice, limit: null, compare_to: null }, target);
    reference = await ran(
      runtime,
      peer.ctx,
      peer.composed,
      !options?.inheritedComparison || checkScope,
    );
  }
  const comparison =
    kind === "baseline"
      ? compareView(payload, reference.payload, kind)
      : typeof kind === "object"
        ? compareRuns(payload, reference.payload, "peer", kind)
        : compareRuns(payload, reference.payload, "run");
  return { ...current, reference, comparison, presentation };
}
