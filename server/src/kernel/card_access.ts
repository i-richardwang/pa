import {
  type AttributionPayload,
  AttributionPayloadSchema,
  type CardPayload,
  type CheckedGraph,
  type CrystalBoxPayload,
  isAttributionId,
  KernelError,
  suppressionSubsumes,
  typeCheckAnalysis,
} from "@pa/kernel";
import {
  attributionTitle,
  clockRangeLabel,
  ordersComparison,
  recordedUnit,
  resultContext,
} from "@pa/kernel/protocol";
import { recordedGrantSnapshot } from "../platform/access.ts";
import type { Principal } from "../platform/principal.ts";
import { comparedRequest, runRequest } from "./audit_request.ts";
import type { Audited, AuditService } from "./audit_service.ts";
import {
  type Admission,
  comparedCard,
  composedRun,
  projectComparison,
  projectRun,
} from "./card_projection.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import { usableMetric, visibleSources } from "./discovery.ts";
import { KernelRequestError, kernelErrors } from "./errors.ts";
import type { ExecutionEnvelope } from "./execution.ts";
import type { PublicationManager } from "./publication_manager.ts";
import type { KernelRunRecord } from "./records.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import { executionDigest } from "./views.ts";

const REVOKED = "当前账号权限或治理政策已变更，请重新运行分析";

/** One of the caller's cards that passed live authorization. */
export interface OpenCard extends Admission {
  /** The card as the caller may read it now. */
  payload: CrystalBoxPayload;
  /** The caller on the live publication. */
  live: RequestContext;
  /** The run predates the live publication. */
  stale: boolean;
  /** The graph of the run a comparison is held against, whose values the card shows too. */
  referenceChecked?: CheckedGraph;
  overallChecked?: CheckedGraph;
  recordPlans: ReturnType<typeof projectRun>["recordPlans"];
}

/** Numeric measures of a card, the only ones a total can be broken down for. */
export const measuresOf = (card: CrystalBoxPayload): AttributionPayload["measures"] =>
  card.columns
    .filter((c) => c.role === "measure" && c.scalar === "number")
    .map((column) => {
      const { key, title, quantity } = column;
      const value_unit = recordedUnit(column);
      return { key, title, ...(quantity && { quantity }), ...(value_unit && { value_unit }) };
    });

/** What an attribution takes from the card it explains. */
export function explained(card: CrystalBoxPayload, measure: string) {
  const { scope, clock } = resultContext(card, { measure });
  const compared = card.comparison?.kind === "peer" || card.comparison?.kind === "run";
  const summary = compared ? [`当前：${[clock, ...scope].join(" · ")}`] : scope;
  return {
    title: attributionTitle(card.title),
    trust_badge: card.trust_badge,
    current_label:
      card.comparison?.current_label ?? (clockRangeLabel(card.meta.clock_points) || card.title),
    ...(card.comparison && { reference_label: card.comparison.reference_label }),
    ...(summary.length && { scope: summary }),
  };
}

/** A run whose meaning can no longer be told, such as one of a metric that is gone, is refused. */
function projected<T>(project: () => T): T {
  try {
    return project();
  } catch (error) {
    if (error instanceof KernelError) throw kernelErrors.forbidden(REVOKED);
    throw error;
  }
}

interface OpenOptions {
  live?: RequestContext;
  /** Re-admit a run whose publication is cleaned up on the live one instead of refusing it. */
  fallbackToCurrent?: boolean;
  /** Action envelope receiving the opened card's admitted sources once authorized. */
  envelope?: ExecutionEnvelope;
}

export function cardSources({
  checked,
  referenceChecked,
}: Pick<OpenCard, "checked" | "referenceChecked">): string[] {
  return [
    ...new Set(
      [checked, referenceChecked].flatMap((side) =>
        side ? Object.keys(side.accessed_sources) : [],
      ),
    ),
  ].sort();
}

/**
 * The one way from a card id to what the card shows. Every action on a stored card opens it here,
 * so each is refused for the same reasons, before the action touches the card's data.
 */
export class CardAccess {
  private readonly store: KernelStore;
  private readonly publications: PublicationManager;
  private readonly contexts: RequestContexts;
  private readonly audit?: Pick<AuditService, "audited" | "recordAccessedSources">;
  constructor(
    store: KernelStore,
    publications: PublicationManager,
    contexts: RequestContexts,
    audit?: Pick<AuditService, "audited" | "recordAccessedSources">,
  ) {
    this.store = store;
    this.publications = publications;
    this.contexts = contexts;
    this.audit = audit;
  }

  /**
   * The context `principal` reads `run`'s view in: the run's own publication when
   * `allowHistorical`, else the live one, with the units of the shared view the run came from and
   * any run-local definitions it computed.
   */
  async contextOf(
    principal: Principal,
    run: Pick<KernelRunRecord, "publication_version" | "governance" | "local_units">,
    current: KernelPackage,
    { allowHistorical = true, fallbackToCurrent = false } = {},
  ): Promise<RequestContext> {
    const artifactId = run.governance.artifact_id;
    const artifact = artifactId ? this.store.getArtifact(principal, artifactId) : undefined;
    const pkg = allowHistorical
      ? await this.publicationOf(run.publication_version, current, fallbackToCurrent)
      : current;
    return {
      ...this.contexts.on(principal, pkg, current, { artifact, localUnits: run.local_units }),
      ...(artifactId && { artifactId }),
    };
  }

  private async publicationOf(vintage: string, current: KernelPackage, fallback: boolean) {
    if (vintage === current.manifest.vintage) return current;
    try {
      return await this.publications.snapshotForVintage(vintage);
    } catch (error) {
      if (fallback && error instanceof KernelRequestError && error.code === "CONFLICT")
        return current;
      throw error;
    }
  }

  /**
   * What one of the caller's cards asked for: its run, against its reference when it compares.
   * Read before the card is re-admitted, so an action the admission refuses still records it.
   */
  requestOf(principal: Principal, cardId: string) {
    const card = this.store.getRun(principal, cardId);
    const reference = card.comparison
      ? this.store.getRun(principal, card.comparison.reference_run_id)
      : undefined;
    return comparedRequest(runRequest(card), reference && runRequest(reference));
  }

  /**
   * Opens one of the caller's retained cards on two independent questions. Authorization: every run
   * behind the card must still be covered, or the card is refused. Freshness: a card whose run
   * predates the live publication opens as `stale`, and the action decides what that means. What
   * the card says around its values is told anew, from what the caller may read now.
   */
  async open(
    principal: Principal,
    cardId: string,
    { live: given, fallbackToCurrent = true, envelope }: OpenOptions = {},
  ): Promise<OpenCard> {
    const card = this.store.getRun(principal, cardId);
    // An uncut input to a comparison rank has no independently visible rows.
    if (!card.comparison && card.view_spec.sort?.some(ordersComparison))
      throw kernelErrors.validation("差值排行必须连同对照一起读取，请使用完整对比卡片");
    const live = given ?? (await this.contexts.live(principal));
    const admission = await this.admit(principal, card, live.pkg, fallbackToCurrent);
    const projection = projected(() => projectRun(admission));
    let payload = projection.payload;
    let reference: Admission | undefined;
    if (card.comparison) {
      const { comparison } = card;
      const run = this.store.getRun(principal, comparison.reference_run_id);
      const against = await this.admit(principal, run, live.pkg, true);
      const told = projected(() =>
        projectComparison(comparison, payload, admission.composed, against),
      );
      payload = comparedCard(payload, told);
      reference = against;
    }
    const opened: OpenCard = {
      ...admission,
      overallChecked: projection.overallChecked,
      recordPlans: projection.recordPlans,
      payload,
      ...(reference && { referenceChecked: reference.checked }),
      live,
      stale: !!payload.stale,
    };
    if (envelope) this.audit?.recordAccessedSources(envelope, cardSources(opened));
    return opened;
  }

  /**
   * A run's values are served only while the caller's current viewer of the run's view, grant and
   * `org_scope` together, covers the one they were produced under, the unit still passes the single
   * admissibility boundary (`typeCheck`) under the meet of its own publication's governance and the
   * current one, and that check enforces no suppression the run did not apply. The logic closure
   * must also be unchanged on the publication the run is read on: an in-place edit, such as a
   * rewritten `default_predicate`, voids its runs, since logic they did not come from would explain
   * them.
   */
  private async admit(
    caller: Principal,
    run: KernelRunRecord,
    current: KernelPackage,
    fallbackToCurrent: boolean,
  ): Promise<Admission> {
    const ctx = await this.contextOf(caller, run, current, { fallbackToCurrent });
    const { governance, view_spec } = run;
    const { catalog, manifest } = ctx.pkg;
    if (!ctx.access.subsumesRun(run.viewer, catalog, view_spec))
      throw kernelErrors.forbidden(REVOKED);
    const check = typeCheckAnalysis({
      unit: run.unit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: ctx.analysisFor(view_spec),
      clock: run.clock,
      manifest,
      params: run.params,
      require_aggregated: true,
    });
    if (!check.ok) throw kernelErrors.forbidden(REVOKED, check.diagnostics);
    const digest = projected(() => executionDigest(run.unit, ctx.registry, catalog, view_spec));
    const voided = governance.logic_digest !== digest;
    if (voided || !suppressionSubsumes(check.checked.suppression, governance.suppression))
      throw kernelErrors.forbidden(REVOKED);
    return { run, ctx, checked: check.checked, composed: projected(() => composedRun(ctx, run)) };
  }

  /**
   * One of the caller's attributions as far as they may still read it. Whatever it explains must
   * still be covered, or it is refused as a whole; a dimension is judged on its own runs and leaves
   * alone, counted in `redacted_dimensions`. A dimension that never ran shows only its name, which
   * needs its column to still be visible.
   */
  async openAttribution(
    principal: Principal,
    id: string,
    given?: RequestContext,
    envelope?: ExecutionEnvelope,
    { allowRedacted = true }: { allowRedacted?: boolean } = {},
  ): Promise<AttributionPayload> {
    const { findings, members } = this.store.getAttribution(principal, id);
    const live = given ?? (await this.contexts.live(principal));
    const base = await this.open(principal, findings.base_run_id, { live });
    const { payload: card } = base;
    const admit = (runId: string) =>
      this.admit(principal, this.store.getAttributionRun(principal, runId), live.pkg, true);
    const admittedSources = new Set<string>(cardSources(base));
    const runsOf = new Map<string, string[]>();
    for (const { dimension, run_id } of members)
      if (dimension === null) {
        const adm = await admit(run_id);
        for (const source of Object.keys(adm.checked.accessed_sources)) admittedSources.add(source);
      } else runsOf.set(dimension, [...(runsOf.get(dimension) ?? []), run_id]);
    const columns = new Set(visibleSources(live).flatMap((s) => s.columns.map((c) => c.name)));
    const readable = async ({ key, status }: { key: string; status?: string }) => {
      if (!columns.has(key)) return undefined;
      const runs = runsOf.get(key) ?? [];
      if (!runs.length && (status === "explained" || status === "protected")) return undefined;
      try {
        const sources: string[] = [];
        for (const run of runs) {
          const adm = await admit(run);
          sources.push(...Object.keys(adm.checked.accessed_sources));
        }
        return sources;
      } catch (error) {
        if (error instanceof KernelError || error instanceof KernelRequestError) return undefined;
        throw error;
      }
    };
    const kept = async <T extends { key: string; status?: string }>(entries: T[]) => {
      const verdicts = await Promise.all(entries.map(readable));
      const out: T[] = [];
      for (let i = 0; i < entries.length; i++) {
        const sources = verdicts[i];
        if (!sources) continue;
        out.push(entries[i]!);
        for (const source of sources) admittedSources.add(source);
      }
      return out;
    };
    const [dimensions, unexplored] = [
      await kept(findings.dimensions),
      await kept(findings.unexplored),
    ];
    const redacted =
      findings.dimensions.length +
      findings.unexplored.length -
      dimensions.length -
      unexplored.length;
    // Historical findings kept presentation fields. Only select keys from the stored
    // analysis. Titles and units come from the same admitted card as a fresh explanation.
    const selected = new Set(findings.measures.map(({ key }) => key));
    const measures = measuresOf(card).filter(({ key }) => selected.has(key));
    const measure = measures.find(({ key }) => key === findings.measure.key);
    if (!measure) throw kernelErrors.forbidden(REVOKED);
    if (!allowRedacted && redacted) throw kernelErrors.forbidden(REVOKED);
    const payload = AttributionPayloadSchema.parse({
      ...findings,
      measure,
      measures,
      ...explained(card, findings.measure.key),
      run_id: id,
      dimensions,
      unexplored,
      ...(redacted && { redacted_dimensions: redacted }),
    });
    if (envelope) this.audit?.recordAccessedSources(envelope, admittedSources);
    return payload;
  }

  private auditedOpen<T>(
    principal: Principal,
    cardId: string,
    envelope: ExecutionEnvelope,
    run: () => Promise<Audited<T>>,
  ): Promise<T> {
    if (!this.audit) return run().then((res) => res.value);
    return this.audit.audited(principal, envelope, { action: "card_open", run_id: cardId }, run);
  }

  /** Outermost audited open of one of the caller's Crystal cards (e.g. direct Web card fetch). */
  openCrystalCard(
    principal: Principal,
    cardId: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<CrystalBoxPayload> {
    return this.auditedOpen<CrystalBoxPayload>(principal, cardId, envelope, async () => {
      const { payload } = await this.open(principal, cardId, { envelope });
      return {
        value: payload,
        audit: {
          publication_version: payload.publication_version,
          row_count: payload.rows.length + (payload.comparison?.reference_only?.length ?? 0),
          suppressed_cell_count: payload.meta.suppressed_cell_count,
        },
      };
    });
  }

  /** Outermost audited open of a card or attribution shown in a conversation. */
  openShownCard(
    principal: Principal,
    cardId: string,
    envelope: ExecutionEnvelope = {},
  ): Promise<{ payload: CardPayload; stale: boolean }> {
    return this.auditedOpen<{ payload: CardPayload; stale: boolean }>(
      principal,
      cardId,
      envelope,
      async () => {
        if (isAttributionId(cardId)) {
          const live = await this.contexts.live(principal);
          const payload = await this.openAttribution(principal, cardId, live, envelope, {
            allowRedacted: false,
          });
          return {
            value: { payload, stale: payload.publication_version !== live.pkg.manifest.vintage },
            audit: { publication_version: payload.publication_version },
          };
        }
        const { payload, stale } = await this.resolveCard(principal, cardId, undefined, envelope);
        return {
          value: { payload, stale },
          audit: {
            publication_version: payload.publication_version,
            row_count: payload.rows.length + (payload.comparison?.reference_only?.length ?? 0),
            suppressed_cell_count: payload.meta.suppressed_cell_count,
          },
        };
      },
    );
  }

  /** The verified payload of one of the caller's cards, and whether newer data is published. */
  async resolveCard(
    principal: Principal,
    cardId: string,
    live?: RequestContext,
    envelope?: ExecutionEnvelope,
  ): Promise<{ payload: CrystalBoxPayload; stale: boolean }> {
    const { payload, stale } = await this.open(principal, cardId, { live, envelope });
    return { payload, stale };
  }

  async getCrystalPayload(
    principal: Principal,
    cardId: string,
    envelope?: ExecutionEnvelope,
  ): Promise<CrystalBoxPayload> {
    return (await this.resolveCard(principal, cardId, undefined, envelope)).payload;
  }

  /**
   * What a conversation may still show: every card and recorded scope judged in one context. It
   * serves one request and is then dropped, since it resolves each card only once. An attribution
   * that lost a dimension is refused as a whole here, because the prose around it may speak of it.
   */
  async agentContext(principal: Principal) {
    const live = await this.contexts.live(principal);
    const grant = live.access.grantSnapshot();
    const cards = new Map<string, Promise<{ payload: CardPayload; stale: boolean }>>();
    const attribution = async (id: string) => {
      const payload = await this.openAttribution(principal, id, live, undefined, {
        allowRedacted: false,
      });
      return { payload, stale: payload.publication_version !== live.pkg.manifest.vintage };
    };
    return {
      grant,
      publication_version: live.pkg.manifest.vintage,
      /** Whether the caller may read what was written for them under `recorded`, a stored grant. */
      covers: (recorded: string) => {
        const held = recordedGrantSnapshot(recorded);
        return held !== undefined && live.access.subsumesSession(held, live.pkg.catalog);
      },
      resolveCard: (cardId: string) => {
        const card =
          cards.get(cardId) ??
          (isAttributionId(cardId)
            ? attribution(cardId)
            : this.resolveCard(principal, cardId, live));
        cards.set(cardId, card);
        return card;
      },
      metricAt: (id: string, version: string) => usableMetric(live, id, version),
    };
  }
}
