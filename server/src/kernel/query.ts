import {
  alignComparison,
  type AlignedComparison,
  clockRangeLabel,
  diagnostic,
  diffFrames,
  diffUnits,
  frameOfView,
  frameToViewSpec,
  KernelError,
  parseClockShorthand,
  resolveArtifactClock,
  shiftComparisonClock,
  summarizeDiff,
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
  type DiffSummary,
  type QueryComparison,
  type ViewSpec,
} from "@pa/kernel";
import type { z } from "zod";
import { readable, rejectArchivedMetric, requireMetric, visibleSources } from "./discovery.ts";
import {
  type CardResult,
  type metricRefInput,
  type queryFilterInput,
  type queryInput,
  querySliceInput,
} from "./inputs.ts";
import type { PublicationManager } from "./publication_manager.ts";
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

function metricTitle(ctx: RequestContext, metrics: ViewSpec["metrics"]) {
  const named = metrics
    .slice(0, TITLE_METRICS)
    .map((m) => ctx.registry.resolve(m.unit_id, m.version)?.title ?? m.unit_id)
    .join("、");
  return metrics.length > TITLE_METRICS ? `${named} 等 ${metrics.length} 项` : named;
}

export interface QueryOptions {
  /** Also describe what the card's query controls may offer its viewer. */
  hostContext?: boolean;
  rerun?: boolean;
  title?: string;
  params?: Record<string, unknown>;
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

// 分组省略时，排序仍可能引用首个指标的默认维度。
function implicitGroupBy(ctx: RequestContext, first: ViewSpec["metrics"][number]) {
  const unit = ctx.registry.resolve(first.unit_id, first.version);
  return ViewSpecSchema.shape.group_by.parse(
    unit?.params.find((p) => p.type === "dimensions")?.default,
  );
}

/** The view a query asks for: `base` under the query's edits, before anything composes it. */
function queryView(ctx: RequestContext, input: Query, base?: ViewSpec, options: QueryOptions = {}) {
  const sort = typeof input.sort === "string" ? [input.sort] : input.sort;
  const parsed = parseQueryClock(input.clock ?? base?.clock ?? "latest");
  const previous = base && frameOfView(base);
  const metrics = input.metrics?.map(parseMetricRef);
  const refs = metrics ?? previous?.metrics;
  for (const ref of refs ?? []) rejectArchivedMetric(ctx, ref.unit_id);
  const first = refs?.[0];
  const unit = first && ctx.registry.resolve(first.unit_id, first.version);
  if (options.certifiedOnly && (refs?.length !== 1 || unit?.status !== "certified"))
    throw new KernelError([
      diagnostic("REFERENCE_UNKNOWN", "", "认证指标不存在", "请从当前工作区选择认证指标"),
    ]);
  const dimension = unit?.params.find((p) => p.type === "dimensions");
  const edits = { ...options.params };
  if (
    refs?.length === 1 &&
    dimension &&
    dimension.name !== "group_by" &&
    Object.hasOwn(edits, dimension.name)
  ) {
    edits.group_by = edits[dimension.name];
    delete edits[dimension.name];
  }
  const implicit =
    previous && !previous.group_by && (input.group_by || edits.group_by !== undefined)
      ? implicitGroupBy(ctx, previous.metrics[0]!)
      : undefined;
  const frame = transformFrame(
    previous,
    {
      metrics,
      param_edits: edits,
      group_by: input.group_by,
      filters: input.filters?.map(parseFilter),
      sort: sort?.map((s) =>
        typeof s === "string"
          ? { column: s.replace(/^[+-]/, ""), direction: s.startsWith("-") ? "desc" : "asc" }
          : s,
      ),
      limit: input.limit,
      org_scope: input.org_scope,
      clock: parsed.kind === "clock" ? parsed.clock : { kind: "latest" },
    },
    implicit,
  );
  const modified = [
    options.title,
    options.params,
    input.group_by,
    input.filters,
    input.sort,
    input.limit,
    input.clock,
    input.org_scope,
  ].some((value) => value !== undefined);
  const view = frameToViewSpec(
    frame,
    base && !input.metrics
      ? {
          id: base.id,
          title: options.title ?? base.title,
          domain: base.domain,
          description: base.description,
          presentation: base.presentation,
          space: modified ? "personal" : base.space,
        }
      : { id: newViewId(), title: options.title ?? metricTitle(ctx, frame.metrics) },
  );
  return { view, parsed };
}

function composeQueryView(ctx: RequestContext, { view, parsed }: ReturnType<typeof queryView>) {
  if (parsed.kind === "clock") return prepareView(ctx, view, parsed.clock);
  const probe = prepareView(ctx, view, { kind: "latest" });
  return prepareView(
    ctx,
    view,
    resolveArtifactClock(
      { mode: "relative", spec: parsed },
      probe.unit,
      ctx.registry,
      ctx.pkg.manifest,
    ),
  );
}

function prepareQueryView(
  ctx: RequestContext,
  input: Query,
  base?: ViewSpec,
  options?: QueryOptions,
): ComposedView {
  return composeQueryView(ctx, queryView(ctx, input, base, options));
}

/** `prepareQueryView` for the view a caller asked for by name, told to the runtime before it composes. */
function prepareAskedView(
  { asked }: Pick<QueryRuntime, "asked">,
  ctx: RequestContext,
  input: Query,
  base?: ViewSpec,
  options?: QueryOptions,
): ComposedView {
  const query = queryView(ctx, input, base, options);
  const { view, parsed } = query;
  asked(ctx, parsed.kind === "clock" ? { ...view, clock: parsed.clock } : view);
  return composeQueryView(ctx, query);
}

function derivation(ctx: RequestContext, ref: ViewSpec["metrics"][number]) {
  const unit = ctx.registry.resolve(ref.unit_id, ref.version);
  if (unit?.status !== "derived" || !unit.lineage) return;
  const parent = requireMetric(ctx, unit.lineage.parent_id, unit.lineage.parent_version);
  if (parent.status !== "certified") invalid("这个指标没有可以对比的官方指标");
  return { parent, diff: summarizeDiff(diffUnits(parent, unit, ctx.registry, ctx.pkg.catalog)) };
}
export function viewDerivedDiff(ctx: RequestContext, view: ViewSpec) {
  const diffs: DiffSummary[] = [];
  for (const ref of view.metrics) {
    const unit = ctx.registry.resolve(ref.unit_id, ref.version);
    if (unit?.status !== "derived" || !unit.lineage) continue;
    const parent = ctx.registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version);
    if (parent?.status !== "certified" || !readable(ctx, parent)) continue;
    diffs.push(summarizeDiff(diffUnits(parent, unit, ctx.registry, ctx.pkg.catalog)));
  }
  return diffs.length === 1 ? diffs[0] : undefined;
}

export function baselineView(ctx: RequestContext, view: ViewSpec) {
  const diffs: DiffSummary[] = [];
  const metrics = view.metrics.map((ref) => {
    const derived = derivation(ctx, ref);
    if (!derived) return ref;
    const { parent, diff } = derived;
    diffs.push(diff);
    const params = Object.fromEntries(
      Object.entries(ref.params ?? {}).filter(([k]) => parent.params.some((p) => p.name === k)),
    );
    return { ...ref, unit_id: parent.id, version: parent.version, params };
  });
  if (!diffs.length) invalid("baseline 需要至少一个派生指标");
  return {
    view: frameToViewSpec(transformFrame(frameOfView(view), { metrics, limit: null }), {
      id: newViewId(),
      title: metricTitle(ctx, metrics),
    }),
    diff: diffs.length === 1 ? diffs[0] : diffs,
  };
}

export type QueryResult = CardResult & { comparison?: QueryComparison; context?: CardHostContext };

/** The `compare_to` that compares an edited card the way `comparison` compared its source. */
export function replayedComparison(comparison?: QueryComparison): Query["compare_to"] {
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
    }
  | Extract<CardResult, { ok: false }>;

function orgLabel(scope: ViewSpec["org_scope"], departments: Map<string, string>) {
  return (
    (scope ?? [])
      .map(
        (s) =>
          [
            ...(s.organizations ?? []),
            ...(s.department_ids ?? []).map((id) => departments.get(id) ?? id),
          ].join("、") || "空范围",
      )
      .join(" ∩ ") || "全部授权组织"
  );
}
/** What one caller's query runs on; every member acts for that caller. */
export interface QueryRuntime {
  /** Structural diff from the unit one run of the caller executed to another's. */
  diffRuns: (baseRunId: string, runId: string) => Promise<DiffSummary>;
  orgDirectory: () => ReturnType<PublicationManager["getOrgDirectory"]>;
  /** The context and base view the query starts from, on pinned or latest logic and data. */
  resolve: (latest: boolean) => Promise<{ ctx: RequestContext; view?: ViewSpec }>;
  /** Told the view the caller asked for, before anything decides whether it may run. */
  asked: (ctx: RequestContext, view: ViewSpec) => void;
  /** Runs a composed view as an immutable run; an equal run of the caller is returned as is. */
  execute: (ctx: RequestContext, composed: ComposedView, diff?: DiffSummary) => Promise<CardResult>;
  /** The verified run behind one of the caller's cards, without the comparison a card may carry. */
  reference: (cardId: string) => Promise<CrystalBoxPayload>;
}

async function ran(
  { execute }: Pick<QueryRuntime, "execute">,
  ctx: RequestContext,
  composed: ComposedView,
) {
  const result = await execute(ctx, composed, viewDerivedDiff(ctx, composed.view_spec));
  if (!result.ok) throw new KernelError(result.diagnostics);
  return result.payload;
}

/** The same view one year or one period earlier, aligned against `payload`. */
export async function comparePeriod(
  runtime: Pick<QueryRuntime, "execute">,
  ctx: RequestContext,
  payload: CrystalBoxPayload,
  kind: "yoy" | "mom",
) {
  const reference = await ran(
    runtime,
    ctx,
    prepareQueryView(
      ctx,
      {
        limit: null,
        clock: shiftComparisonClock(payload.meta.clock_points, kind, payload.clock),
      },
      payload.view_spec,
    ),
  );
  return {
    reference,
    comparison: alignComparison(payload, reference, {
      kind,
      current_label: clockRangeLabel(payload.meta.clock_points) || payload.title,
      reference_label: clockRangeLabel(reference.meta.clock_points) || reference.title,
    }),
  };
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
    reference = shiftComparisonClock(meta.clock_points, kind, clock);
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
    note: `对照期无法计算：${error.diagnostics.map((d) => d.message).join("；")}`,
    formula: "current - reference",
    ...(reference && { reference_clock: reference }),
    reference_row_count: 0,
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
  const saved = await runtime.resolve(false);
  const target = prepareAskedView(runtime, saved.ctx, input, saved.view, options);
  const pinned = await ran(
    runtime,
    saved.ctx,
    prepareQueryView(saved.ctx, { limit: null }, target.view_spec),
  );
  const live = await runtime.resolve(true);
  const clock = frozenClock(pinned.clock, pinned.meta.clock_points);
  const latest = await ran(
    runtime,
    live.ctx,
    prepareQueryView(live.ctx, { ...input, clock }, live.view, options),
  );
  const changed =
    pinned.unit_id !== latest.unit_id ||
    pinned.unit_version !== latest.unit_version ||
    JSON.stringify(pinned.view_spec.metrics) !== JSON.stringify(latest.view_spec.metrics);
  const diff = changed ? await runtime.diffRuns(pinned.run_id, latest.run_id) : undefined;
  return {
    pinned,
    latest,
    ...(diff && { diff }),
    comparison: alignComparison(latest, pinned, {
      kind: "latest",
      current_label: "最新口径与数据",
      reference_label: "锁定版本",
      diff,
    }),
  };
}

export async function evaluateQuery(
  runtime: QueryRuntime,
  input: Query,
  fromSaved: boolean,
  options?: QueryOptions,
): Promise<EvaluatedQuery> {
  const { orgDirectory, resolve } = runtime;
  const kind = input.compare_to;
  if (kind === "latest" && !fromSaved) invalid("latest 对比须从已存视图发起");
  if (kind === "latest") {
    const { pinned, latest, comparison } = await comparePinnedToLatest(runtime, input, options);
    return { ok: true, payload: latest, comparison, reference: pinned };
  }
  const { ctx, view } = await resolve(input.pin_mode === "latest");
  const target = prepareAskedView(runtime, ctx, input, view, options);
  const payload = await ran(runtime, ctx, target);
  if (!kind) return { ok: true, payload };
  if (kind === "yoy" || kind === "mom")
    return { ok: true, payload, ...(await comparePeriod(runtime, ctx, payload, kind)) };
  let reference: CrystalBoxPayload;
  let peerNames: ReturnType<typeof diffFrames>;
  let diff: DiffSummary | DiffSummary[] | undefined;
  const base = target.view_spec;
  if (kind === "baseline") {
    const result = baselineView(ctx, base);
    diff = result.diff;
    reference = await ran(runtime, ctx, prepareView(ctx, result.view, payload.clock));
  } else if (typeof kind === "string") {
    reference = await runtime.reference(kind);
  } else {
    const peerView = prepareQueryView(ctx, { ...kind, limit: null }, base);
    const peer = peerView.view_spec;
    reference = await ran(runtime, ctx, peerView);
    const hasDepartments = [base, peer].some((v) =>
      v.org_scope?.some((clause) => clause.department_ids?.length),
    );
    const departments = hasDepartments ? (await orgDirectory()).departments : [];
    const names = new Map(departments.map((d) => [d.department_id, d.department_name]));
    const titles = new Map(
      visibleSources(ctx).flatMap((s) => s.columns.map((c) => [c.name, c.title] as const)),
    );
    peerNames = diffFrames(
      {
        ...frameOfView(base),
        org_label: orgLabel(base.org_scope, names),
        clock_points: payload.meta.clock_points,
      },
      {
        ...frameOfView(peer),
        org_label: orgLabel(peer.org_scope, names),
        clock_points: reference.meta.clock_points,
      },
      {
        columnTitle: (key) => titles.get(key) ?? key,
        metric: (ref) => ctx.registry.resolve(ref.unit_id, ref.version),
      },
    );
  }
  const compareKind = typeof kind === "object" ? "peer" : kind === "baseline" ? kind : "run";
  function label(side: CrystalBoxPayload, other: CrystalBoxPayload, isCurrent: boolean) {
    if (compareKind === "baseline") return `${side.title}（${isCurrent ? "当前" : "官方指标"}）`;
    if (side.title !== other.title) return side.title;
    const clock = clockRangeLabel(side.meta.clock_points);
    const qualifier =
      clock !== clockRangeLabel(other.meta.clock_points) ? clock : isCurrent ? "当前" : "对照";
    return `${side.title}（${qualifier}）`;
  }
  return {
    ok: true,
    payload,
    reference,
    comparison: {
      ...alignComparison(payload, reference, {
        kind: compareKind,
        current_label: peerNames?.current_label ?? label(payload, reference, true),
        reference_label: peerNames?.reference_label ?? label(reference, payload, false),
        diff,
      }),
      ...(typeof kind === "object" && { slice: kind }),
    },
  };
}
