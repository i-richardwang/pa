import {
  type AlignedComparison,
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
  ViewSpecSchema,
  type ClockSpec,
  type CardHostContext,
  type ComposedView,
  type CrystalBoxPayload,
  type QueryComparison,
  type QueryFramePatch,
  type ViewPresentation,
  type ViewSpec,
} from "@pa/kernel";
import type { z } from "zod";
import { compareRuns, compareView } from "./card_projection.ts";
import { rejectArchivedMetric, requireMetric } from "./discovery.ts";
import {
  type CardResult,
  type metricRefInput,
  type queryFilterInput,
  type queryInput,
  querySliceInput,
} from "./inputs.ts";
import { versionChanges } from "./metric_reading.ts";
import type { RequestContext } from "./request_context.ts";
import { newViewId, prepareView } from "./views.ts";

/** A fixed clock is a concrete point or series; `latest` freezes to the points it resolved to. */
export function frozenClock(spec: ClockSpec, points: string[]): ClockSpec {
  if (spec.kind !== "latest") return spec;
  return points.length === 1 ? { kind: "point", at: points[0]! } : { kind: "series", points };
}

type Query = z.infer<typeof queryInput>;

function invalid(message: string): never {
  throw new KernelError([
    diagnostic("PARAM_INVALID", "", message, "请用 catalog 核对视图、指标及其版本"),
  ]);
}
function parseMetricRef(m: z.infer<typeof metricRefInput>) {
  if (typeof m === "string") return ViewMetricRefSchema.parse({ unit_id: m });
  if (m.id && m.unit_id && m.id !== m.unit_id) invalid("指标引用不能同时指定不同的 id 与 unit_id");
  const unit_id = m.unit_id ?? m.id;
  if (!unit_id) invalid("指标引用须指定 id 或 unit_id");
  return ViewMetricRefSchema.parse({
    unit_id,
    ...(m.version !== undefined && { version: m.version }),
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
function metricRefs(input: Query, source?: ComposedView) {
  let retained = false;
  let added = false;
  const metrics = input.metrics?.map(parseMetricRef).map((ref) => {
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
      added = true;
      return ref;
    }
    return {
      ...previous,
      ...ref,
      ...(ref.params && { params: { ...previous.params, ...ref.params } }),
    };
  });
  // A new column must align to the rows already on screen, including intrinsic axes omitted
  // from view_spec.group_by. Each metric binds only the keys it still needs.
  const group_by =
    source && metrics && metrics.length > 1 && retained && added
      ? source.columns.filter((c) => c.role === "dimension").map((c) => c.key)
      : undefined;
  return { metrics, group_by };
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
    for (const { name, type, default: preset } of previous.unit.params) {
      if (type === "dimensions" || !Object.hasOwn(ref.params, name)) continue;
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
 * `measure` of `base`, or of the only one. A lone metric's dimensions argument is the grouping of
 * the whole view.
 */
function argumentsOf(
  ctx: RequestContext,
  metrics: ViewSpec["metrics"],
  base: ComposedView | undefined,
  { params = {}, measure }: QueryOptions,
): Pick<QueryFramePatch, "args" | "group_by"> {
  const passed = (metric: number, values: Record<string, unknown>) =>
    Object.keys(values).length ? { args: { metric, values } } : {};
  if (measure !== undefined) {
    const source = base && columnSource(base, measure);
    const index =
      source &&
      metrics.findIndex((ref) => ref.unit_id === source.ref.unit_id && ref.as === source.ref.as);
    if (index === undefined || index < 0)
      invalid(`结果中没有指标列「${measure}」，无法为它设置参数`);
    if (metrics.length > 1) return passed(index, params);
  }
  const [ref, ...others] = metrics;
  if (others.length && Object.keys(params).length)
    invalid("视图含多个指标，请用 measure 指明 params 属于哪个指标列");
  const unit = ctx.registry.resolve(ref!.unit_id, ref!.version);
  const dimension = unit?.params.find((p) => p.type === "dimensions")?.name;
  if (dimension === undefined || !Object.hasOwn(params, dimension)) return passed(0, params);
  const { [dimension]: raw, ...values } = params;
  const grouping = ViewSpecSchema.shape.group_by.safeParse(unwrapJsonInput(raw, dimension));
  if (!grouping.success) invalid("分组维度不合法");
  return { ...passed(0, values), group_by: grouping.data };
}

function businessComparison(input: Query["compare_to"]): BusinessComparison | null | undefined {
  if (input === undefined || input === null || input === "yoy" || input === "mom") return input;
  if (typeof input === "string" || ("metrics" in input && input.metrics)) return null;
  if ("shift" in input) return input;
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
  const sort = clearRank ? [] : typeof input.sort === "string" ? [input.sort] : input.sort;
  const parsed = parseQueryClock(input.clock ?? base?.clock ?? "latest");
  const previous = base && frameOfView(base);
  const edited = metricRefs(input, source);
  const metrics = input.recipe && ctx.recipe ? [{ unit_id: ctx.recipe.id }] : edited.metrics;
  const refs = metrics ?? previous?.metrics;
  for (const ref of refs ?? []) rejectArchivedMetric(ctx, ref.unit_id);
  const first = refs?.[0];
  const unit = first && ctx.registry.resolve(first.unit_id, first.version);
  if (options.certifiedOnly && (refs?.length !== 1 || unit?.status !== "certified"))
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "官方指标不存在", "请从当前工作区选择官方指标"),
    ]);
  const asked = refs && argumentsOf(ctx, refs, source, options);
  const group_by = input.group_by ?? asked?.group_by ?? edited.group_by;
  const frame = transformFrame(previous, {
    metrics,
    args: asked?.args,
    group_by,
    filters: input.filters?.map(parseFilter),
    sort: sort?.map((s) =>
      typeof s === "string"
        ? { column: s.replace(/^[+-]/, ""), direction: s.startsWith("-") ? "desc" : "asc" }
        : s,
    ),
    compare_to,
    limit: clearRank ? null : input.limit,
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
    origin: ctx.sourceView?.view,
    sort: input.sort === undefined,
    focus: input.presentation === undefined,
  };
  return { view, parsed, inherit, title: options.title };
}

function composeQueryView(
  ctx: RequestContext,
  { view, parsed, inherit, title }: ReturnType<typeof queryView>,
) {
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
  return composed;
}

export function prepareQueryView(
  ctx: RequestContext,
  input: Query,
  base?: ComposedView,
  options?: QueryOptions,
): ComposedView {
  return composeQueryView(ctx, queryView(ctx, input, base, options));
}

/** `prepareQueryView` for the view a caller asked for by name, told to the runtime before it composes. */
function prepareAskedView(
  { asked }: Pick<QueryRuntime, "asked">,
  ctx: RequestContext,
  input: Query,
  base?: ComposedView,
  options?: QueryOptions,
): ComposedView {
  const query = queryView(ctx, input, base, options);
  const { view, parsed } = query;
  asked(ctx, parsed.kind === "clock" ? { ...view, clock: parsed.clock } : view);
  return composeQueryView(ctx, query);
}

/** `view` with every derived metric replaced by the official one it was derived from. */
export function baselineView(ctx: RequestContext, view: ViewSpec): ViewSpec {
  const metrics = view.metrics.map((ref) => {
    const unit = ctx.registry.resolve(ref.unit_id, ref.version);
    if (unit?.status !== "derived" || !unit.lineage) return ref;
    const parent = requireMetric(ctx, unit.lineage.parent_id, unit.lineage.parent_version);
    if (parent.status !== "certified") invalid("这个指标没有可以对比的官方指标");
    const { params = {}, ...call } = ref;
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

export type QueryResult = CardResult & { comparison?: QueryComparison; context?: CardHostContext };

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
type EvaluatedQuery =
  | {
      ok: true;
      payload: CrystalBoxPayload;
      comparison?: AlignedComparison;
      reference?: CrystalBoxPayload;
      presentation?: ViewPresentation;
    }
  | Extract<CardResult, { ok: false }>;

/** What one caller's query runs on; every member acts for that caller. */
export interface QueryRuntime {
  /** The context and base view the query starts from, on pinned or latest logic and data. */
  resolve: (latest: boolean) => Promise<{ ctx: RequestContext; view?: ComposedView }>;
  /** Told the view the caller asked for, before anything decides whether it may run. */
  asked: (ctx: RequestContext, view: ViewSpec) => void;
  /** Runs a composed view as an immutable run; an equal run of the caller is returned as is. */
  execute: (ctx: RequestContext, composed: ComposedView) => Promise<CardResult>;
  /** The verified run behind one of the caller's cards, without the comparison a card may carry. */
  reference: (cardId: string) => Promise<CrystalBoxPayload>;
}

async function ran(
  { execute }: Pick<QueryRuntime, "execute">,
  ctx: RequestContext,
  composed: ComposedView,
) {
  const result = await execute(ctx, composed);
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result.payload;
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
) {
  const { composed, point_pairs } = referenceView(ctx, source, payload.meta.clock_points, kind);
  const reference = await ran(runtime, ctx, composed);
  const comparison =
    typeof kind === "string"
      ? compareView(payload, reference, kind, undefined, point_pairs)
      : compareRuns(payload, reference, "peer", kind, point_pairs);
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
  const target = prepareAskedView(runtime, saved.ctx, input, saved.view, options);
  const pinned = await ran(
    runtime,
    saved.ctx,
    prepareQueryView(saved.ctx, { limit: null }, target),
  );
  const live = await runtime.resolve(true);
  const clock = frozenClock(pinned.clock, pinned.meta.clock_points);
  const head = prepareQueryView(live.ctx, { ...input, clock }, live.view, options);
  const latest = await ran(runtime, live.ctx, head);
  const diffs = versionChanges(saved.ctx, target, head);
  return {
    pinned,
    latest,
    comparison: compareView(latest, pinned, "latest", diffs),
    presentation: head.view_spec.presentation,
  };
}

export async function evaluateQuery(
  runtime: QueryRuntime,
  input: Query,
  fromSaved: boolean,
  options?: QueryOptions,
): Promise<EvaluatedQuery> {
  const { resolve } = runtime;
  const kind = input.compare_to;
  if (kind === "latest" && !fromSaved) invalid("latest 对比须从已存视图发起");
  if (kind === "latest") {
    const { pinned, latest, comparison, presentation } = await comparePinnedToLatest(
      runtime,
      input,
      options,
    );
    return { ok: true, payload: latest, comparison, reference: pinned, presentation };
  }
  const { ctx, view } = await resolve(input.pin_mode === "latest");
  const target = prepareAskedView(runtime, ctx, input, view, options);
  const presentation = target.view_spec.presentation;
  const payload = await ran(runtime, ctx, target);
  if (target.view_spec.compare_to)
    return {
      ok: true,
      payload,
      presentation,
      ...(await compareBusiness(runtime, ctx, target, payload, target.view_spec.compare_to)),
    };
  if (!kind) return { ok: true, payload, presentation };
  let reference: CrystalBoxPayload;
  const base = target.view_spec;
  if (kind === "baseline") {
    reference = await ran(runtime, ctx, prepareView(ctx, baselineView(ctx, base), payload.clock));
  } else if (typeof kind === "string") {
    reference = await runtime.reference(kind);
  } else {
    if ("shift" in kind) invalid("无效的时间偏移");
    const peerView = prepareQueryView(
      ctx,
      {
        ...kind,
        limit: null,
        compare_to: null,
      },
      target,
    );
    reference = await ran(runtime, ctx, peerView);
  }
  const comparison =
    kind === "baseline"
      ? compareView(payload, reference, kind)
      : typeof kind === "object"
        ? compareRuns(payload, reference, "peer", kind)
        : compareRuns(payload, reference, "run");
  return { ok: true, payload, reference, comparison, presentation };
}
