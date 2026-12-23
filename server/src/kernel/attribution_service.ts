import {
  type AnalysisUnit,
  attributeDimension,
  type AttributionDimension,
  type AttributionPayload,
  type AttributionRun,
  type AttributionTotal,
  attributionTotal,
  clockRangeLabel,
  type ComposedView,
  diagnostic,
  extractRatioSpec,
  isAttributionId,
  type KernelDiagnostic,
  KernelError,
  MAX_ATTRIBUTION_DIMENSIONS,
  type MeasuredColumns,
  type MeasuredSide,
  type OutputColumn,
  rankDimensions,
  RATIO_PARTS,
  typeCheck,
  unfold,
  unwrapJsonInput,
  type ViewSpec,
  withRatioParts,
} from "@pa/kernel";
import {
  activeGroupBy,
  attributionTitle,
  cardContext,
  pinnedDimensions,
} from "@pa/kernel/protocol";
import type { Principal } from "../platform/principal.ts";
import type { AuditRequest } from "../protocol/audit.ts";
import { type Audited, type AuditService, requestedId } from "./audit_service.ts";
import type { CardAccess, OpenCard } from "./card_access.ts";
import { unknownReference, visibleSources } from "./discovery.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { explainInput } from "./inputs.ts";
import { unnamedRecipe } from "./metric_definition.ts";
import { frozenClock } from "./query.ts";
import type { QueryExecutionService } from "./query_service.ts";
import type { AttributionMember, KernelRunRecord } from "./records.ts";
import type { RequestContext } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import { newViewId, prepareView } from "./views.ts";

type AttributionRequest = Extract<AuditRequest, { kind: "attribution" }>;

function refuse(message: string, suggestion: string): never {
  throw new KernelError([diagnostic("PARAM_INVALID", "", message, suggestion)]);
}
const named = (entries: readonly { key: string; title: string }[]) =>
  entries.map(({ key, title }) => `${key}（${title}）`).join("、");

/** One side of an attribution: the view of the measure alone, and the columns that carry it. */
interface Side {
  ctx: RequestContext;
  view: ViewSpec;
  columns: MeasuredColumns;
}

/** Numeric measures of a card, the only ones a total can be broken down for. */
const measuresOf = (run: KernelRunRecord): OutputColumn[] =>
  run.payload.columns.filter((c) => c.role === "measure" && c.scalar === "number");

/** `metric` with the two quantities of the ratio `measure` beside it, when it is one. */
function companionOf(
  ctx: RequestContext,
  metric: AnalysisUnit,
  measure: string,
): AnalysisUnit | undefined {
  const flat = unfold(metric, ctx.registry);
  const ratio = extractRatioSpec(flat, measure);
  if (!ratio) return undefined;
  const { lineage: _, assertions: _a, invariants: _i, ...unit } = withRatioParts(flat, ratio);
  return unnamedRecipe({ ...unit, version: "draft", status: "draft", space: "personal" });
}

/** The checked view of `side` under `group_by`, before anything runs it. */
function composed({ ctx, view }: Pick<Side, "ctx" | "view">, group_by: string[]): ComposedView {
  return prepareView(ctx, { ...view, group_by }, view.clock ?? { kind: "latest" });
}

/** What a metric adds to a view: the key of each measure there, and in the metric itself. */
function contributed(
  ctx: RequestContext,
  { metrics, org_scope, clock }: ViewSpec,
  ref: ViewSpec["metrics"][number],
  metric: AnalysisUnit,
) {
  const grouping = metric.params.find((p) => p.type === "dimensions");
  const check = typeCheck({
    unit: metric,
    registry: ctx.registry,
    catalog: ctx.pkg.catalog,
    policy: ctx.policy,
    manifest: ctx.pkg.manifest,
    viewer: ctx.analysisFor({ org_scope }),
    clock: clock ?? { kind: "latest" },
    params: { ...ref.params, ...(grouping && { [grouping.name]: [] }) },
  });
  if (!check.ok) throw new KernelError(check.diagnostics);
  const primary = metric.primary_measure;
  const all = ref.measures === "all" || !primary;
  const whole = metrics.length === 1 && !ref.as && ref.measures !== "primary";
  return check.checked.output_columns
    .filter((c) => c.role === "measure" && (all || whole || c.key === primary))
    .map(({ key }) => ({ key, shown: ref.as ?? key }));
}

/**
 * The metric of a card that yields `measure`, alone and whole, over the rows and at the point the
 * card showed. A ratio is read through a companion that also yields its two quantities; the metric
 * itself stands in where governance admits no companion.
 */
function sideOf({ run, ctx }: OpenCard, measure: string): Side {
  const { filters, org_scope, metrics } = run.view_spec;
  for (const ref of metrics) {
    const metric = ctx.registry.resolve(ref.unit_id, ref.version) ?? unknownReference();
    const found = contributed(ctx, run.view_spec, ref, metric).find((c) => c.shown === measure);
    if (!found) continue;
    if (!metric.params.some((p) => p.type === "dimensions"))
      refuse(
        `「${metric.title}」的分组固定在指标定义里，没有可供拆解的维度`,
        "请改用可以选择分组维度的指标",
      );
    const of = (unit: AnalysisUnit): ViewSpec => ({
      id: newViewId(),
      title: metric.title,
      space: "personal",
      metrics: [
        { unit_id: unit.id, version: unit.version, ...(ref.params && { params: ref.params }) },
      ],
      ...(filters && { filters }),
      ...(org_scope && { org_scope }),
      clock: frozenClock(run.clock, run.payload.meta.clock_points),
    });
    const plain: Side = { ctx, view: of(metric), columns: { measure: found.key } };
    const companion = companionOf(ctx, metric, found.key);
    if (!companion) return plain;
    const widened: Side = {
      ctx: { ...ctx, recipe: companion, registry: ctx.registry.overlay(companion) },
      view: of(companion),
      columns: { ...plain.columns, ...RATIO_PARTS },
    };
    try {
      composed(widened, []);
      return widened;
    } catch (error) {
      if (error instanceof KernelError) return plain;
      throw error;
    }
  }
  throw new Error(`No metric of run ${run.run_id} yields ${measure}`);
}

/**
 * Breaks a card's total, or the change a comparison card shows, down by dimension. Every number
 * comes from an ordinary governed run of the caller; the service only picks the runs and lets
 * `attributeDimension` say what their numbers support.
 */
export class AttributionService {
  private readonly store: KernelStore;
  private readonly cards: CardAccess;
  private readonly queries: QueryExecutionService;
  private readonly audit: AuditService;
  private readonly gate: ExecutionGate;
  constructor(
    store: KernelStore,
    cards: CardAccess,
    queries: QueryExecutionService,
    audit: AuditService,
    gate: ExecutionGate,
  ) {
    this.store = store;
    this.cards = cards;
    this.queries = queries;
    this.audit = audit;
    this.gate = gate;
  }

  /**
   * Explains one of the caller's cards, every slice of each dimension included; `top_n` concerns
   * only what a model reads of it. The handle of an attribution alone reopens it; with anything
   * else asked, or slices its record lacks, the card behind it is explained anew.
   */
  async explain(
    principal: Principal,
    raw: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<AttributionPayload> {
    const entry = { action: "explain", run_id: requestedId(raw, "run_id") };
    return this.audit.audited(principal, envelope, entry, async () => {
      const { present: _, ...input } = explainInput.parse(unwrapJsonInput(raw, "input"));
      const { run_id, dimensions, top_n } = input;
      const prior = isAttributionId(run_id)
        ? this.store.getAttribution(principal, run_id).payload
        : undefined;
      const cardId = prior?.base_run_id ?? run_id;
      const measure = input.measure ?? prior?.measure.key;
      const asked: AttributionRequest = {
        ...this.cards.requestOf(principal, cardId),
        kind: "attribution",
        ...(measure && { measure }),
        ...(dimensions && { dimensions }),
      };
      this.audit.probing(envelope, asked);
      const lacking =
        top_n !== undefined &&
        prior?.dimensions.some((d) => d.status === "explained" && d.truncated);
      if (prior && !input.measure && !dimensions && !lacking) {
        const value = await this.cards.openAttribution(principal, run_id);
        return { value, audit: { publication_version: value.publication_version, request: asked } };
      }
      try {
        return await this.broken(principal, cardId, { measure, dimensions }, asked, envelope);
      } finally {
        // Every member run notes its own view as asked for; a failure is still about this request.
        this.audit.probing(envelope, asked);
      }
    });
  }

  private async broken(
    principal: Principal,
    cardId: string,
    input: { measure?: string; dimensions?: string[] },
    asked: AttributionRequest,
    envelope: ExecutionEnvelope,
  ): Promise<Audited<AttributionPayload>> {
    const [base, reference] = await this.sides(principal, cardId);
    const { measure, measures } = this.measured(base.run, reference?.run, input.measure);
    const work = new Attributor(principal, this.queries, this.store, this.gate.budgeted(envelope));
    const current = await work.total(sideOf(base, measure.key));
    const before = reference && (await work.total(sideOf(reference, measure.key)));
    const { chosen, unexplored } = this.dimensions(base, reference, current.run, input.dimensions);
    const dimensions: AttributionDimension[] = [];
    for (const dimension of chosen)
      dimensions.push(await work.dimension(dimension, current, before));
    const { payload } = base.run;
    const { comparison, publication_version } = payload;
    const body = {
      base_run_id: base.run.id,
      mode: before ? ("change" as const) : ("structure" as const),
      title: attributionTitle(payload.title),
      trust_badge: payload.trust_badge,
      publication_version,
      measure: {
        key: measure.key,
        title: measure.title,
        ...(measure.quantity && { quantity: measure.quantity }),
      },
      measures: measures.map(({ key, title }) => ({ key, title })),
      current_label:
        comparison?.current_label ?? (clockRangeLabel(payload.meta.clock_points) || payload.title),
      ...(comparison && { reference_label: comparison.reference_label }),
      current_total: current.total.value,
      ...(before && {
        reference_total: before.total.value,
        delta: current.total.value - before.total.value,
      }),
      dimensions: rankDimensions(dimensions),
      unexplored,
    };
    const shared = [base, reference].flatMap((side) => (side ? [side.run.run_id] : []));
    for (const run of shared) this.queries.lease(principal, run);
    const run_id = this.store.recordAttribution(base.run, body, [
      ...shared.map((run) => ({ dimension: null, run_id: run })),
      ...work.members,
    ]);
    return {
      value: { ...body, run_id },
      audit: {
        unit_id: payload.unit_id,
        unit_version: payload.unit_version,
        publication_version,
        sensitivity_tags: [...work.sensitivity].sort(),
        suppressed_cell_count: work.suppressed,
        request: { ...asked, measure: measure.key, dimensions: chosen.map((d) => d.key) },
      },
    };
  }

  /** The card and, when it compares, the run it is measured against, each at one point in time. */
  private async sides(principal: Principal, cardId: string): Promise<[OpenCard, OpenCard?]> {
    const base = await this.cards.open(principal, cardId, { fallbackToCurrent: false });
    const { reference_run_id, payload } = base.run;
    const comparison = payload.comparison;
    if (comparison && !comparison.comparable)
      refuse(
        `这张卡片的两侧不可比：${comparison.note ?? "口径或时点不同"}`,
        "请先用 query 的 compare_to 取得可比的结果，再对它归因",
      );
    const reference = reference_run_id
      ? await this.cards.open(principal, reference_run_id, {
          live: base.live,
          fallbackToCurrent: false,
        })
      : undefined;
    for (const { run } of [base, ...(reference ? [reference] : [])]) {
      const points = run.payload.meta.clock_points;
      if (points.length > 1)
        refuse(
          `归因只针对单个时点，这张卡片包含 ${points.length} 个时点（${clockRangeLabel(points)}）`,
          "请用 query 从这张卡片取其中一个时点；要解释两个时点之间的变化，对该时点加 compare_to",
        );
    }
    return [base, reference];
  }

  /** The measure to explain and every one that could be; a card of several has to be told which. */
  private measured(base: KernelRunRecord, reference?: KernelRunRecord, asked?: string) {
    const all = measuresOf(base);
    const opposite = reference && new Set(measuresOf(reference).map((c) => c.key));
    const measures = opposite ? all.filter((c) => opposite.has(c.key)) : all;
    if (!measures.length)
      refuse(
        all.length ? "对比两侧没有同名的数值指标列，无法归因" : "这张卡片没有数值指标列，无法归因",
        "请对展示同一指标的卡片归因",
      );
    if (!asked && measures.length > 1)
      refuse(
        `卡片有多个指标列，请用 measure 指定一个：${named(measures)}`,
        "归因一次只拆解一个指标",
      );
    const measure = asked ? measures.find((c) => c.key === asked) : measures[0];
    if (!measure) refuse(`卡片没有可归因的指标列「${asked}」`, `可选指标列：${named(measures)}`);
    return { measure, measures };
  }

  /** The dimensions to break the total down by, and those the default cap leaves out. */
  private dimensions(
    base: OpenCard,
    reference: OpenCard | undefined,
    total: KernelRunRecord,
    asked?: string[],
  ) {
    const pinned = pinnedDimensions(base.run.view_spec);
    if (reference) for (const key of pinnedDimensions(reference.run.view_spec)) pinned.add(key);
    const shown = activeGroupBy(base.run.payload);
    const place = (key: string) => (shown.includes(key) ? shown.indexOf(key) : shown.length);
    const candidates = cardContext(total.payload, visibleSources(base.live))
      .dimensions.filter((d) => d.groupable && !pinned.has(d.key))
      .map(({ key, title }) => ({ key, title }))
      .toSorted((a, b) => place(a.key) - place(b.key));
    if (!candidates.length)
      refuse(
        `「${base.run.payload.title}」没有可供拆解的维度`,
        "它的数据源没有当前账号可分组的维度，或这些维度已被筛选固定为单个取值",
      );
    if (!asked)
      return {
        chosen: candidates.slice(0, MAX_ATTRIBUTION_DIMENSIONS),
        unexplored: candidates.slice(MAX_ATTRIBUTION_DIMENSIONS),
      };
    const byKey = new Map(candidates.map((d) => [d.key, d]));
    const unknown = asked.filter((key) => !byKey.has(key));
    if (unknown.length)
      refuse(
        `不能按「${unknown.join("、")}」拆解：维度不存在、不可见或已被筛选固定`,
        `可用维度：${named(candidates)}`,
      );
    return { chosen: [...new Set(asked)].map((key) => byKey.get(key)!), unexplored: [] };
  }
}

interface Total extends Side {
  run: KernelRunRecord;
  total: AttributionTotal;
}

/** The governed runs of one attribution, and what they add to its record. */
class Attributor {
  readonly members: AttributionMember[] = [];
  readonly sensitivity = new Set<string>();
  suppressed = 0;
  private readonly principal: Principal;
  private readonly queries: QueryExecutionService;
  private readonly store: KernelStore;
  private readonly envelope: ExecutionEnvelope;
  constructor(
    principal: Principal,
    queries: QueryExecutionService,
    store: KernelStore,
    envelope: ExecutionEnvelope,
  ) {
    this.principal = principal;
    this.queries = queries;
    this.store = store;
    this.envelope = envelope;
  }

  private async run(side: Side, dimension: string | null): Promise<KernelRunRecord> {
    const view = composed(side, dimension === null ? [] : [dimension]);
    const { value, audit } = await this.queries.executeCard(
      this.principal,
      side.ctx,
      view,
      undefined,
      this.envelope,
    );
    if (!value.ok) throw new KernelError(value.diagnostics);
    const { run_id } = value.payload;
    this.members.push({ dimension, run_id });
    for (const tag of audit?.sensitivity_tags ?? []) this.sensitivity.add(tag);
    this.suppressed += value.payload.meta.suppressed_cell_count;
    return this.store.getRun(this.principal, run_id);
  }

  /** The whole a side's dimensions are parts of. */
  async total(side: Side): Promise<Total> {
    const run = await this.run(side, null);
    const total = attributionTotal(evidenceOf(run), side.columns);
    if (!total)
      refuse(
        "待拆解的总量为空或受隐私保护，无法归因",
        "请放宽筛选条件或扩大组织范围后重新查询，再对新结果归因",
      );
    return { ...side, run, total };
  }

  /** One dimension; one the kernel does not admit is passed over with the reason it gives. */
  async dimension(
    dimension: { key: string; title: string },
    current: Total,
    reference: Total | undefined,
  ): Promise<AttributionDimension> {
    const split = async (side: Total): Promise<MeasuredSide> => ({
      total: side.total,
      run: evidenceOf(await this.run(side, dimension.key)),
      columns: side.columns,
    });
    try {
      return attributeDimension({
        dimension,
        current: await split(current),
        ...(reference && { reference: await split(reference) }),
      });
    } catch (error) {
      if (!(error instanceof KernelError)) throw error;
      return { ...dimension, status: "skipped", reason: reasonOf(error.diagnostics) };
    }
  }
}

const reasonOf = ([first]: readonly KernelDiagnostic[]) => first?.message ?? "内核未接受该维度";

const evidenceOf = ({ payload, governance }: KernelRunRecord): AttributionRun => ({
  rows: payload.rows,
  suppressed_cell_count: payload.meta.suppressed_cell_count,
  suppression: governance.suppression,
});
