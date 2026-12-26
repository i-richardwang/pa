import {
  isCategorical,
  type AnalysisUnit,
  attributeDimension,
  type AttributionDimension,
  type AttributionPayload,
  type AttributionRun,
  type AttributionTotal,
  attributionTotal,
  clockRangeLabel,
  columnSource,
  type ComposedView,
  type CrystalBoxPayload,
  diagnostic,
  extractRatioSpec,
  isAttributionId,
  isLocalMetricRef,
  type KernelDiagnostic,
  KernelError,
  MAX_ATTRIBUTION_DIMENSIONS,
  type MeasuredColumns,
  type MeasuredSide,
  rankDimensions,
  RATIO_PARTS,
  unfold,
  unwrapJsonInput,
  type ViewSpec,
  withRatioParts,
} from "@pa/kernel";
import {
  activeGroupBy,
  explainableMeasures,
  intrinsicDimensions,
  pinnedDimensions,
  sameValueUnit,
} from "@pa/kernel/protocol";
import type { Principal } from "../platform/principal.ts";
import { viewLogic } from "../protocol/artifacts.ts";
import type { AuditRequest } from "../protocol/audit.ts";
import { type Audited, type AuditService, requestedId } from "./audit_service.ts";
import {
  type CardAccess,
  cardSources,
  explained,
  measuresOf,
  type OpenCard,
} from "./card_access.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { explainInput } from "./inputs.ts";
import { localUnit } from "./metric_definition.ts";
import { frozenClock } from "./query.ts";
import type { QueryExecutionService } from "./query_service.ts";
import type { AttributionMember, KernelRunRecord } from "./records.ts";
import { type RequestContext, withLocalUnits } from "./request_context.ts";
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
  /** True when `view` runs a synthesized ratio companion unit rather than the user's metric. */
  isCompanion?: true;
}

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
  return localUnit({ ...unit, status: "draft", space: "personal" });
}

/** The checked view of `side` under `group_by`, before anything runs it. */
function composed({ ctx, view }: Pick<Side, "ctx" | "view">, group_by: string[]): ComposedView {
  return prepareView(ctx, { ...view, group_by }, view.clock ?? { kind: "latest" });
}

/**
 * The metric of a card that yields `measure`, alone and whole, over the rows and at the point the
 * card showed. A ratio is read through a companion that also yields its two quantities; the metric
 * itself stands in where governance admits no companion.
 */
function sideOf({ run, ctx, composed: card }: OpenCard, measure: string): Side {
  const source = columnSource(card, measure);
  if (!source) throw new Error(`No metric of run ${run.run_id} yields ${measure}`);
  const { filters, org_scope } = run.view_spec;
  const { ref, unit: metric } = source;
  const of = (unit: AnalysisUnit, local: boolean): ViewSpec => ({
    id: newViewId(),
    title: metric.title,
    space: "personal",
    metrics: [
      {
        unit_id: unit.id,
        version: unit.version,
        ...(local && { local: true as const }),
        ...(ref.params && { params: ref.params }),
      },
    ],
    ...(filters && { filters }),
    ...(org_scope && { org_scope }),
    clock: frozenClock(run.clock, run.values.meta.clock_points),
  });
  const plain: Side = {
    ctx,
    view: of(metric, isLocalMetricRef(ref)),
    columns: { measure: source.measure },
  };
  const companion = companionOf(ctx, metric, source.measure);
  if (!companion) return plain;
  const widened: Side = {
    ctx: withLocalUnits(ctx, [companion]),
    view: of(companion, true),
    columns: { ...plain.columns, ...RATIO_PARTS },
    isCompanion: true,
  };
  try {
    composed(widened, []);
    return widened;
  } catch (error) {
    if (error instanceof KernelError) return plain;
    throw error;
  }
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
   * else asked, the card behind it is explained anew.
   */
  async explain(
    principal: Principal,
    raw: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<AttributionPayload> {
    const entry = { action: "explain", run_id: requestedId(raw, "run_id") };
    return this.audit.audited(principal, envelope, entry, async () => {
      const { present: _, ...input } = explainInput.parse(unwrapJsonInput(raw, "input"));
      const { run_id, dimensions } = input;
      const prior = isAttributionId(run_id)
        ? this.store.getAttribution(principal, run_id).findings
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
      if (prior && !input.measure && !dimensions) {
        const value = await this.cards.openAttribution(principal, run_id, undefined, envelope);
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
    const { measure, measures } = this.measured(base.payload, reference?.payload, input.measure);
    this.audit.recordAccessedSources(envelope, [
      ...cardSources(base),
      ...(reference ? cardSources(reference) : []),
    ]);
    const work = new Attributor(principal, this.queries, this.store, this.gate.budgeted(envelope));
    const current = await work.total(sideOf(base, measure.key));
    const before = reference && (await work.total(sideOf(reference, measure.key)));
    const { chosen, unexplored } = this.dimensions(base, reference, current.card, input.dimensions);
    const dimensions: AttributionDimension[] = [];
    for (const dimension of chosen)
      dimensions.push(await work.dimension(dimension, current, before));
    const { payload } = base;
    const { publication_version } = payload;
    const findings = {
      base_run_id: base.run.id,
      mode: before ? ("change" as const) : ("structure" as const),
      publication_version,
      measure,
      measures,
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
    const run_id = this.store.recordAttribution(base.run, findings, [
      ...shared.map((run) => ({ dimension: null, run_id: run })),
      ...work.members,
    ]);
    return {
      value: { ...findings, ...explained(payload, measure.key), run_id },
      audit: {
        ...viewLogic(payload.view_spec),
        publication_version,
        accessed_sources: [...work.accessedSources].sort(),
        suppressed_cell_count: work.suppressed,
        request: { ...asked, measure: measure.key, dimensions: chosen.map((d) => d.key) },
      },
    };
  }

  /** The card and, when it compares, the run it is measured against, each at one point in time. */
  private async sides(principal: Principal, cardId: string): Promise<[OpenCard, OpenCard?]> {
    const base = await this.cards.open(principal, cardId, { fallbackToCurrent: false });
    const { comparison } = base.payload;
    if (comparison && !comparison.comparable)
      refuse(
        `这张卡片的两侧不可比：${comparison.note ?? "口径或时点不同"}`,
        "请先用 query 的 compare_to 取得可比的结果，再对它归因",
      );
    const reference = comparison?.reference_run_id
      ? await this.cards.open(principal, comparison.reference_run_id, {
          live: base.live,
          fallbackToCurrent: false,
        })
      : undefined;
    for (const { run } of [base, ...(reference ? [reference] : [])]) {
      const points = run.values.meta.clock_points;
      if (points.length > 1)
        refuse(
          `归因只针对单个时点，这张卡片包含 ${points.length} 个时点（${clockRangeLabel(points)}）`,
          "请用 query 从这张卡片取其中一个时点；要解释两个时点之间的变化，对该时点加 compare_to",
        );
    }
    return [base, reference];
  }

  /** The measure to explain and every one that could be; a card of several has to be told which. */
  private measured(base: CrystalBoxPayload, reference?: CrystalBoxPayload, asked?: string) {
    const all = measuresOf(base);
    const opposite = reference && new Map(measuresOf(reference).map((c) => [c.key, c]));
    const paired = opposite
      ? all.filter((c) => {
          const peer = opposite.get(c.key);
          return peer && sameValueUnit(c.value_unit, peer.value_unit);
        })
      : all;
    if (!paired.length)
      refuse(
        all.length ? "对比两侧没有同名的数值指标列，无法归因" : "这张卡片没有数值指标列，无法归因",
        "请对展示同一指标的卡片归因",
      );
    const eligibleKeys = new Set(explainableMeasures(base).map((c) => c.key));
    const refKeys = reference && new Set(explainableMeasures(reference).map((c) => c.key));
    const measures = paired.filter(
      (c) => eligibleKeys.has(c.key) && (!refKeys || refKeys.has(c.key)),
    );
    if (!asked && measures.length > 1)
      refuse(
        `卡片有多个指标列，请用 measure 指定一个：${named(measures)}`,
        "归因一次只拆解一个指标",
      );
    const measure = asked ? measures.find((c) => c.key === asked) : measures[0];
    if (measure) return { measure, measures };
    const target = asked ? paired.find((c) => c.key === asked) : paired[0];
    if (!target) refuse(`卡片没有可归因的指标列「${asked}」`, `可选指标列：${named(measures)}`);
    for (const side of [base, reference]) {
      if (!side) continue;
      const fixed = intrinsicDimensions(side, target.key);
      if (!fixed)
        refuse(
          `「${target.title}」的分组固定在指标定义里，没有可供拆解的维度`,
          "请改用可以选择分组维度的指标",
        );
      const pinned = pinnedDimensions(side.view_spec);
      const missing = fixed.filter((c) => !pinned.has(c.key));
      if (missing.length)
        refuse(
          `「${target.title}」按${missing.map((c) => c.title).join("、")}分别计算，不是单一总量`,
          "请先用筛选将每个分组限定为单个取值，再做归因拆解",
        );
      if (!side.rows.length) refuse("待拆解的结果为空，无法归因", "请调整筛选条件后重新查询");
    }
    refuse(`「${target.title}」没有可供拆解的维度`, "请选择有可用分组维度的指标或调整筛选条件");
  }

  /** The dimensions to break the total down by, and those the default cap leaves out. */
  private dimensions(
    base: OpenCard,
    reference: OpenCard | undefined,
    total: CrystalBoxPayload,
    asked?: string[],
  ) {
    const pinned = pinnedDimensions(base.run.view_spec);
    if (reference) for (const key of pinnedDimensions(reference.run.view_spec)) pinned.add(key);
    const shown = activeGroupBy(base.payload);
    const place = (key: string) => (shown.includes(key) ? shown.indexOf(key) : shown.length);
    const candidates = (total.controls?.dimensions ?? [])
      .filter((d) => d.groupable && !pinned.has(d.key))
      .toSorted(
        (a, b) =>
          Number(isCategorical(b.scalar)) - Number(isCategorical(a.scalar)) ||
          place(a.key) - place(b.key),
      )
      .map(({ key, title }) => ({ key, title }));
    if (!candidates.length)
      refuse(
        `「${base.payload.title}」没有可供拆解的维度`,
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
  card: CrystalBoxPayload;
  total: AttributionTotal;
}

/** The governed runs of one attribution, and what they add to its record. */
class Attributor {
  readonly members: AttributionMember[] = [];
  readonly accessedSources = new Set<string>();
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

  private async run(side: Side, dimension: string | null) {
    const view = composed(side, dimension === null ? [] : [dimension]);
    const { value, audit } = await this.queries.executeCard(
      this.principal,
      side.ctx,
      view,
      this.envelope,
      side.isCompanion ? { internalAttribution: true } : undefined,
    );
    if (!value.ok) throw new KernelError(value.diagnostics);
    const { payload: card } = value;
    this.members.push({ dimension, run_id: card.run_id });
    for (const source of audit?.accessed_sources ?? []) this.accessedSources.add(source);
    this.suppressed += card.meta.suppressed_cell_count;
    return {
      card,
      evidence: evidenceOf(this.store.getAttributionRun(this.principal, card.run_id)),
    };
  }

  /** The whole a side's dimensions are parts of. */
  async total(side: Side): Promise<Total> {
    const { card, evidence } = await this.run(side, null);
    if (evidence.rows.length > 1)
      refuse(
        `待拆解的目标返回了 ${evidence.rows.length} 行，不是单一总量，无法归因`,
        "请先筛选出单一总量后再做归因拆解",
      );
    const total = attributionTotal(evidence, side.columns);
    if (!total)
      refuse(
        "待拆解的总量为空或受隐私保护，无法归因",
        "请放宽筛选条件或扩大组织范围后重新查询，再对新结果归因",
      );
    return { ...side, card, total };
  }

  /** One dimension; one the kernel does not admit is passed over with the reason it gives. */
  async dimension(
    dimension: { key: string; title: string },
    current: Total,
    reference: Total | undefined,
  ): Promise<AttributionDimension> {
    const split = async (side: Total): Promise<MeasuredSide> => ({
      total: side.total,
      run: (await this.run(side, dimension.key)).evidence,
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

const evidenceOf = ({ values, governance }: KernelRunRecord): AttributionRun => ({
  rows: values.rows,
  suppressed_cell_count: values.meta.suppressed_cell_count,
  suppression: governance.suppression,
});
