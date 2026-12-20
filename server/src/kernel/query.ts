import { randomBytes } from "node:crypto";
import {
  diagnostic,
  diffUnits,
  KernelError,
  OrgScopeSchema,
  parseClockShorthand,
  resolveArtifactClock,
  shiftComparisonClock,
  summarizeDiff,
  USER_IDENT_RE,
  ViewFilterSchema,
  ViewMetricRefSchema,
  ViewSpecSchema,
  type AnalysisUnit,
  type ClockSpec,
  type ComposedView,
  type CrystalBoxPayload,
  type DiffSummary,
  type ScopedOrgScope,
  type ViewSpec,
} from "@pa/kernel";
import { z } from "zod";
import { narrowPrincipal, type Principal } from "../platform/principal.ts";
import { alignComparison } from "./comparison.ts";
import { requireMetric } from "./discovery.ts";
import type { CardResult, KernelService, RequestContext } from "./service.ts";
import { prepareView } from "./views.ts";

const ident = z.string().regex(USER_IDENT_RE);
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const clock = z
  .union([z.string(), z.array(z.string()), z.record(z.string(), z.unknown())])
  .describe(
    "latest、YYYY-MM、YYYY-MM-DD、YYYY-MM..YYYY-MM、last_N_months / last_N_years、时点数组或 ClockSpec",
  );
const metric = z.union([
  ident,
  z.strictObject({
    id: ident.optional(),
    unit_id: ident.optional(),
    version: z.string().min(1).optional(),
    as: ident.optional(),
    params: z.record(ident, z.unknown()).optional(),
  }),
]);
const filter = z.strictObject({
  column: ident,
  op: z.enum(["eq", "neq", "in"]).optional(),
  value: scalar.optional(),
  values: z.array(scalar).min(1).optional(),
});
const filters = z.array(filter);
const peer = z.strictObject({
  clock: clock.optional(),
  metrics: z.array(metric).min(1).optional(),
  filters: filters.optional(),
  org_scope: OrgScopeSchema.optional(),
});
export const queryInput = peer.extend({
  from: z.string().min(1).optional().describe("官方视图、已存视图或本人的 run_id"),
  pin_mode: z.enum(["pinned", "latest"]).optional(),
  group_by: ViewSpecSchema.shape.group_by,
  sort: z
    .union([z.string(), z.array(z.string()), ViewSpecSchema.shape.sort.unwrap()])
    .optional()
    .describe("-列名 降序，+列名 或 列名 升序"),
  limit: ViewSpecSchema.shape.limit,
  compare_to: z
    .union([z.string().min(1), peer])
    .optional()
    .describe("yoy、mom、baseline、latest（已存视图）、run_id 或对照切片"),
  present: z.boolean().optional().describe("默认展示卡片，中间查询可设为 false"),
});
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
export function standalone(
  unit: AnalysisUnit,
  params: Record<string, unknown>,
  clock: ClockSpec,
): ViewSpec {
  const dim = unit.params.find((p) => p.type === "dimensions");
  const values = Object.fromEntries(Object.entries(params).filter(([k]) => k !== dim?.name));
  return {
    id: `view_${randomBytes(4).toString("hex")}`,
    title: unit.title,
    space: "personal",
    clock,
    metrics: [{ unit_id: unit.id, version: unit.version, params: values }],
    group_by: dim ? z.array(ident).parse(params[dim.name]) : undefined,
  };
}

function parseMetricRef(m: z.infer<typeof metric>) {
  if (typeof m === "string") return ViewMetricRefSchema.parse({ unit_id: m });
  if (m.id && m.unit_id && m.id !== m.unit_id) invalid("指标引用不能同时指定不同的 id 与 unit_id");
  const unit_id = m.unit_id ?? m.id;
  if (!unit_id) invalid("指标引用须指定 id 或 unit_id");
  return ViewMetricRefSchema.parse({
    unit_id,
    ...(m.version !== undefined && { version: m.version }),
    ...(m.as !== undefined && { as: m.as }),
    ...(m.params !== undefined && { params: m.params }),
  });
}

function parseFilter(f: z.infer<typeof filter>) {
  const op = f.op ?? (f.values !== undefined && f.value === undefined ? "in" : "eq");
  const parsed = ViewFilterSchema.safeParse(
    op === "in"
      ? { column: f.column, op, values: f.values }
      : { column: f.column, op, value: f.value },
  );
  if (!parsed.success) invalid(`筛选条件「${f.column}」不合法：eq/neq 传 value，in 传 values`);
  return parsed.data;
}

function clockRangeLabel(points: readonly string[]): string {
  if (!points.length) return "";
  return points.length === 1 ? points[0]! : `${points[0]}..${points.at(-1)}`;
}

function edit(ctx: RequestContext, input: Query, base?: ViewSpec): ComposedView {
  const metrics = input.metrics?.map(parseMetricRef) ?? base?.metrics;
  if (!metrics) invalid("请指定 from 或 metrics");
  const title = input.metrics
    ? metrics.map((m) => ctx.registry.resolve(m.unit_id, m.version)?.title ?? m.unit_id).join("、")
    : base?.title;
  const sort = typeof input.sort === "string" ? [input.sort] : input.sort;
  const view: ViewSpec = {
    id: base?.id ?? `view_${randomBytes(4).toString("hex")}`,
    space: "personal",
    ...base,
    title: title ?? "分析",
    metrics,
    group_by: input.group_by ?? base?.group_by,
    filters: input.filters?.map(parseFilter) ?? base?.filters,
    sort:
      sort?.map((s) =>
        typeof s === "string"
          ? {
              column: s.replace(/^[+-]/, ""),
              direction: s.startsWith("-") ? ("desc" as const) : ("asc" as const),
            }
          : s,
      ) ?? base?.sort,
    limit: input.limit ?? base?.limit,
  };
  const parsed = parseClockShorthand(input.clock ?? view.clock ?? "latest");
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

export function baselineView(ctx: RequestContext, view: ViewSpec) {
  const diffs: DiffSummary[] = [];
  const metrics = view.metrics.map((ref) => {
    const unit = ctx.registry.resolve(ref.unit_id, ref.version);
    if (unit?.status !== "derived" || !unit.lineage) return ref;
    const parent = requireMetric(ctx, unit.lineage.parent_id, unit.lineage.parent_version);
    if (parent.status !== "certified") invalid("派生指标缺少官方基线");
    diffs.push(summarizeDiff(diffUnits(parent, unit, ctx.registry)));
    const params = Object.fromEntries(
      Object.entries(ref.params ?? {}).filter(([k]) => parent.params.some((p) => p.name === k)),
    );
    return { ...ref, unit_id: parent.id, version: parent.version, params };
  });
  if (!diffs.length) invalid("baseline 需要至少一个派生指标");
  return {
    view: { ...view, metrics, limit: undefined },
    diff: diffs.length === 1 ? diffs[0] : diffs,
  };
}

export type QueryResult = CardResult & { comparison?: ReturnType<typeof alignComparison> };
interface QueryRuntime {
  service: KernelService;
  inherited: ScopedOrgScope[];
  resolve: (p: Principal, latest: boolean) => Promise<{ ctx: RequestContext; view?: ViewSpec }>;
  execute: (
    p: Principal,
    ctx: RequestContext,
    composed: ComposedView,
    diff?: DiffSummary,
  ) => Promise<CardResult>;
}

export async function evaluateQuery(
  runtime: QueryRuntime,
  p: Principal,
  input: Query,
  savedId?: string,
): Promise<QueryResult> {
  const { service, resolve, execute } = runtime;
  const kind = input.compare_to;
  if (kind === "latest" && !savedId) invalid("latest 对比须从已存视图发起");
  const scope = (s: Query["org_scope"]) => narrowPrincipal(p, s?.kind === "scoped" ? s : undefined);
  const principal = input.org_scope
    ? scope(input.org_scope)
    : narrowPrincipal(p, runtime.inherited);
  const { ctx, view } = await resolve(principal, kind !== "latest" && input.pin_mode === "latest");
  const target = edit(ctx, input, view);
  async function run(p: Principal, ctx: RequestContext, c: ComposedView) {
    const { unit } = c;
    const parent =
      unit.status === "derived" &&
      unit.lineage &&
      ctx.registry.resolve(unit.lineage.parent_id, unit.lineage.parent_version);
    const result = await execute(
      p,
      ctx,
      c,
      parent ? summarizeDiff(diffUnits(parent, unit, ctx.registry)) : undefined,
    );
    if (!result.ok) throw new KernelError(result.diagnostics);
    return result.payload;
  }
  if (kind === "latest" && savedId) {
    const pinned = await run(
      principal,
      ctx,
      edit(ctx, {}, { ...target.view_spec, limit: undefined }),
    );
    const latest = await resolve(principal, true);
    const clock = frozenClock(pinned.clock, pinned.meta.clock_points);
    const current = await run(
      principal,
      latest.ctx,
      edit(latest.ctx, { ...input, clock }, latest.view),
    );
    const changed =
      pinned.unit_id !== current.unit_id ||
      pinned.unit_version !== current.unit_version ||
      JSON.stringify(pinned.view_spec?.metrics) !== JSON.stringify(current.view_spec?.metrics);
    const diff = changed
      ? await service.diffArtifactRuns(principal, savedId, pinned.run_id, current.run_id)
      : undefined;
    return {
      ok: true,
      payload: current,
      comparison: alignComparison(current, pinned, {
        kind,
        current_label: "最新口径与数据",
        reference_label: "锁定版本",
        diff,
      }),
    };
  }
  const payload = await run(principal, ctx, target);
  if (!kind) return { ok: true, payload };
  let reference: CrystalBoxPayload;
  let diff: DiffSummary | DiffSummary[] | undefined;
  const base = { ...target.view_spec, limit: undefined };
  if (kind === "yoy" || kind === "mom") {
    reference = await run(
      principal,
      ctx,
      edit(ctx, { clock: shiftComparisonClock(payload.meta.clock_points, kind) }, base),
    );
  } else if (kind === "baseline") {
    const result = baselineView(ctx, base);
    diff = result.diff;
    reference = await run(principal, ctx, prepareView(ctx, result.view, payload.clock));
  } else if (typeof kind === "string") {
    reference = await service.getCrystalPayload(p, kind);
  } else {
    const peerPrincipal = kind.org_scope ? scope(kind.org_scope) : principal;
    const peerCtx =
      peerPrincipal === principal
        ? ctx
        : (await resolve(peerPrincipal, input.pin_mode === "latest")).ctx;
    reference = await run(
      peerPrincipal,
      peerCtx,
      edit(peerCtx, kind, { ...base, ...(kind.metrics && { sort: undefined }) }),
    );
  }
  const compareKind =
    typeof kind === "object"
      ? "peer"
      : kind === "yoy" || kind === "mom" || kind === "baseline"
        ? kind
        : "run";
  const currentClockLabel = clockRangeLabel(payload.meta.clock_points);
  const refClockLabel = clockRangeLabel(reference.meta.clock_points);
  const current_label =
    compareKind === "yoy" || compareKind === "mom"
      ? currentClockLabel || payload.title
      : compareKind === "baseline"
        ? `${payload.title}（派生）`
        : payload.title === reference.title && currentClockLabel !== refClockLabel
          ? `${payload.title}（${currentClockLabel}）`
          : payload.title === reference.title
            ? `${payload.title}（当前）`
            : payload.title;
  const reference_label =
    compareKind === "yoy" || compareKind === "mom"
      ? refClockLabel || reference.title
      : compareKind === "baseline"
        ? `${reference.title}（官方基线）`
        : payload.title === reference.title && currentClockLabel !== refClockLabel
          ? `${reference.title}（${refClockLabel}）`
          : payload.title === reference.title
            ? `${reference.title}（对照）`
            : reference.title;
  return {
    ok: true,
    payload,
    comparison: alignComparison(payload, reference, {
      kind: compareKind,
      current_label,
      reference_label,
      alignClockByIndex: compareKind === "yoy" || compareKind === "mom",
      diff,
    }),
  };
}
