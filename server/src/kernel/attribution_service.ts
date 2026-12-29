import {
  isCategorical,
  attributeDimension,
  type AttributionDimension,
  type AttributionPayload,
  AttributionPayloadSchema,
  type AttributionRun,
  type AttributionTotal,
  attributionTotal,
  clockRangeLabel,
  type ComposedView,
  diagnostic,
  type SupportedAttributionPlan,
  logicDigest,
  canonical,
  type ViewFilter,
  type AnalysisUnit,
  sameAttributionValue,
  isAttributionId,
  isLocalMetricRef,
  type KernelDiagnostic,
  KernelError,
  MAX_ATTRIBUTION_DIMENSIONS,
  type MeasuredColumns,
  type MeasuredSide,
  cardGrouping,
  type DimensionName,
  RATIO_PARTS,
  unwrapJsonInput,
  type ViewMetricRef,
  type ViewSpec,
  withRatioParts,
} from "@pa/kernel";
import type { Principal } from "../platform/principal.ts";
import { viewLogic } from "../protocol/artifacts.ts";
import type { AuditRequest } from "../protocol/audit.ts";
import { type Audited, type AuditService, requestedId } from "./audit_service.ts";
import {
  type CardAccess,
  availableDimensions,
  explained,
  measured,
  type MeasuredCard,
  type MeasuredCards,
  measuresOf,
  type OpenCard,
} from "./card_access.ts";
import type { ExecutionEnvelope, ExecutionGate } from "./execution.ts";
import { explainInput } from "./inputs.ts";
import { localUnit } from "./metric_definition.ts";
import type { QueryExecutionService } from "./query_service.ts";
import type { AttributionMember, KernelRunRecord } from "./records.ts";
import { replaySlots, type RequestContext, withLocalUnits } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import { assertReplayableMetrics, frozenClock, newViewId, prepareView } from "./views.ts";

type AttributionRequest = Extract<AuditRequest, { kind: "attribution" }>;

function refuse(message: string, suggestion: string): never {
  throw new KernelError([diagnostic("PARAM_INVALID", "", message, suggestion)]);
}
const named = (entries: readonly { key: string; title: string }[]) =>
  entries.map(({ key, title }) => `${key}（${title}）`).join("、");

function filterKey(filter: ViewFilter) {
  if (!("values" in filter)) return canonical(filter);
  const values = [...new Set(filter.values)];
  if (filter.op === "in" && values.length === 1)
    return canonical({ column: filter.column, op: "eq", value: values[0] });
  return canonical({ ...filter, values: values.map(canonical).sort() });
}

function comparisonFacts(
  { current: base, reference, differentOrganizations }: MeasuredCards,
  current: number,
  previous: number,
) {
  const facts = ({ targets, ctx, run, key: measure }: MeasuredCard) => {
    const { source } = targets.get(measure)!;
    const filters = [...new Set(run.view_spec.filters?.map(filterKey))].sort();
    return {
      logic: canonical([
        source.measure,
        source.unit.version,
        logicDigest(source.unit, ctx.registry, ctx.pkg.catalog),
      ]),
      point: run.values.meta.clock_points[0],
      population: canonical([filters, source.checked.params]),
    };
  };
  const a = facts(base),
    b = facts(reference!);
  const time = a.point !== b.point;
  const group = a.population !== b.population || differentOrganizations;
  const caliber = a.logic !== b.logic;
  const differences = (["time", "group", "caliber"] as const).filter(
    (key) => ({ time, group, caliber })[key],
  );
  const comparison_kind = differences.length === 1 ? differences[0]! : "run";
  const kind = base.payload.comparison!.kind;
  const labels = {
    time: kind === "yoy" ? "同比" : kind === "mom" ? "环比" : "时点对比",
    group: "群体差异",
    caliber: "口径差异",
    run: "两次运行对比",
  };
  return {
    mode: "change" as const,
    comparison_kind,
    comparison_label: labels[comparison_kind],
    reference_total: previous,
    delta: current - previous,
  } as const;
}

/** One side of an attribution: the view of the measure alone, and the columns that carry it. */
interface Side {
  ctx: RequestContext;
  ref: ViewMetricRef;
  view: ViewSpec;
  columns: MeasuredColumns;
  family: SupportedAttributionPlan;
  disclosed: number;
  reuse: boolean;
}

/** The checked view of `side` under `group_by`, before anything runs it. */
function composed({ ctx, view }: Pick<Side, "ctx" | "view">, group_by: string[]): ComposedView {
  return prepareView(ctx, { ...view, group_by }, view.clock ?? { kind: "latest" });
}

function sideOf(
  { run, ctx: live, targets, key: measure }: MeasuredCard,
  principal: Principal,
  store: KernelStore,
): Side {
  const { plan: family, disclosed, source, reuse } = targets.get(measure)!;
  // Admission has proved the live grant covers the recorded scope, not that it is identical.
  let ctx: RequestContext = {
    ...live,
    analysisFor: (view) => ({ ...live.analysisFor(view), org_clauses: run.viewer.org_clauses }),
  };
  const { filters, org_scope } = run.view_spec;
  const { ref, unit: metric } = source;
  // A run's source id alone grants nothing. Reopen the owner's view and match its current pins.
  const origin = run.governance.source_view_id;
  if (origin && ctx.archivedPersonal.size && !ctx.artifactId) {
    const saved = store.findArtifact(principal, origin);
    if (saved && !saved.archived_at && saved.owner_id === principal.userId)
      ctx.archivedReplayRefs = replaySlots(saved);
  }
  assertReplayableMetrics(ctx, [ref]);
  let unit = metric;
  if (family.kind === "weighted_ratio") {
    const companions: AnalysisUnit[] = [];
    unit = withRatioParts(family, (definition) => {
      const local = localUnit(definition);
      companions.push(local);
      return local;
    });
    ctx = withLocalUnits(ctx, companions);
  }
  return {
    ctx,
    ref,
    family,
    disclosed,
    reuse,
    columns: { measure: source.measure, ...(family.kind === "weighted_ratio" && RATIO_PARTS) },
    view: {
      id: newViewId(),
      title: metric.title,
      space: "personal",
      metrics: [
        {
          unit_id: unit.id,
          version: unit.version,
          ...((unit !== metric || isLocalMetricRef(ref)) && { local: true as const }),
          ...(ref.params && { params: ref.params }),
        },
      ],
      ...(filters && { filters }),
      ...(org_scope && { org_scope }),
      clock: frozenClock(run.clock, run.values.meta.clock_points),
    },
  };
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
        const value = await this.cards.openAttribution(principal, run_id, undefined, envelope, {
          allowRedacted: envelope.channel !== "agent",
        });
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
    const base = await this.cards.open(principal, cardId, { fallbackToCurrent: false, envelope });
    const { reference, payload } = base;
    const { comparison } = payload;
    if (comparison && !comparison.comparable)
      refuse(
        `这张卡片的两侧不可比：${comparison.note ?? "口径或时点不同"}`,
        "请先用 query 的 compare_to 取得可比的结果，再对它归因",
      );
    for (const { run } of reference ? [base, reference] : [base]) {
      const points = run.values.meta.clock_points;
      if (points.length > 1)
        refuse(
          `归因只针对单个时点，这张卡片包含 ${points.length} 个时点（${clockRangeLabel(points)}）`,
          "请用 query 从这张卡片取其中一个时点；要解释两个时点之间的变化，对该时点加 compare_to",
        );
    }
    const measures = measuresOf(payload);
    if (!input.measure && measures.length > 1)
      refuse(
        `卡片有多个指标列，请用 measure 指定一个：${named(measures)}`,
        "归因一次只拆解一个指标",
      );
    const measure = input.measure ? measures.find((c) => c.key === input.measure) : measures[0];
    if (!measure) {
      if (input.measure && !payload.columns.some((c) => c.key === input.measure))
        refuse(`卡片没有可归因的指标列「${input.measure}」`, `可选指标列：${named(measures)}`);
      refuse(
        base.refusal ?? "原卡未披露可拆解的整体，或该指标不支持归因",
        "请将固定分组筛选至单值，或直接按维度分组查看",
      );
    }
    const available_dimensions = availableDimensions(base, measure.key);
    const chosen = this.dimensions(base, measure.key, input.dimensions);
    const work = new Attributor(principal, this.queries, this.store, this.gate.budgeted(envelope));
    const sides = measured(base, measure.key);
    // Check both sides before any total or slice runs. Slice diagnostics can become skipped dimensions.
    const main = sideOf(sides.current, principal, this.store);
    const peer = sides.reference && sideOf(sides.reference, principal, this.store);
    const current = await work.total(main);
    const before = peer && (await work.total(peer));
    const dimensions: AttributionDimension[] = [];
    for (const dimension of chosen)
      dimensions.push(await work.dimension(dimension, current, before));
    const { publication_version } = payload;
    const findings = {
      base_run_id: base.run.id,
      ...(!input.dimensions && { scanned: true as const }),
      publication_version,
      measure,
      measures,
      current_total: current.total.value,
      ...(before
        ? comparisonFacts(sides, current.total.value, before.total.value)
        : { mode: "structure" as const }),
      ...((cardGrouping(payload).axes.length || payload.view_spec.limit !== undefined) && {
        scope_note: "拆解当前筛选范围的全部分组，不受主卡排名或条数限制。",
      }),
      dimensions,
      available_dimensions,
    };
    const shared = [base, reference].flatMap((side) => (side ? [side.run.run_id] : []));
    for (const run of shared) this.queries.lease(principal, run);
    const run_id = this.store.recordAttribution(base.run, findings, [
      ...shared.map((run) => ({ dimension: null, run_id: run })),
      ...work.members,
    ]);
    return {
      value: AttributionPayloadSchema.parse({ ...findings, ...explained(sides), run_id }),
      audit: {
        ...viewLogic(payload.view_spec),
        publication_version,
        accessed_sources: [...work.accessedSources].sort(),
        suppressed_cell_count: work.suppressed,
        request: { ...asked, measure: measure.key, dimensions: chosen.map((d) => d.key) },
      },
    };
  }

  private dimensions(base: OpenCard, measure: string, asked?: string[]): DimensionName[] {
    const candidates = base.targets.get(measure)!.dimensions;
    if (!asked)
      return candidates
        .filter((d) => isCategorical(d.scalar))
        .slice(0, MAX_ATTRIBUTION_DIMENSIONS)
        .map(({ key, title }) => ({ key, title }));
    const available_dimensions = candidates.map(({ key, title }) => ({ key, title }));
    const byKey = new Map(available_dimensions.map((d) => [d.key, d]));
    const unknown = asked.filter((key) => !byKey.has(key));
    if (unknown.length)
      refuse(
        `不能按「${unknown.join("、")}」拆解：维度不存在、不可见或已被筛选固定`,
        `可用维度：${named(candidates)}`,
      );
    return [...new Set(asked)].map((key) => byKey.get(key)!);
  }
}

interface Total extends Side {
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
      { attributionSource: side.ref },
    );
    if (!value.ok) throw new KernelError(value.diagnostics);
    const { payload: card } = value;
    this.members.push({ dimension, run_id: card.run_id });
    for (const source of audit?.accessed_sources ?? []) this.accessedSources.add(source);
    this.suppressed += card.meta.suppressed_cell_count;
    return evidenceOf(this.store.getAttributionRun(this.principal, card.run_id));
  }

  /** The whole a side's dimensions are parts of. */
  async total(side: Side): Promise<Total> {
    if (side.reuse) return { ...side, total: { value: side.disclosed } };
    const evidence = await this.run(side, null);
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
    if (!sameAttributionValue(total.value, side.disclosed))
      refuse("重算整体与原卡数值不一致，无法归因", "请重新查询原卡后再拆解");
    return { ...side, total: { ...total, value: side.disclosed } };
  }

  /** One dimension; one the kernel does not admit is passed over with the reason it gives. */
  async dimension(
    dimension: DimensionName,
    current: Total,
    reference: Total | undefined,
  ): Promise<AttributionDimension> {
    const split = async (side: Total): Promise<MeasuredSide> => ({
      total: side.total,
      run: await this.run(side, dimension.key),
      columns: side.columns,
    });
    try {
      return attributeDimension({
        dimension,
        family: current.family,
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
  suppression: governance.suppression,
});
