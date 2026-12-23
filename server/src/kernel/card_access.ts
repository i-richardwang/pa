import {
  type AttributionPayload,
  type CardPayload,
  type CheckedGraph,
  type CrystalBoxPayload,
  isAttributionId,
  KernelError,
  suppressionSubsumes,
  typeCheck,
} from "@pa/kernel";
import type { Principal } from "../platform/principal.ts";
import { formatAttributionForAgent, formatQueryForAgent } from "./agent_format.ts";
import { comparedRequest, runRequest } from "./audit_request.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import { visibleSources } from "./discovery.ts";
import { KernelRequestError, kernelErrors } from "./errors.ts";
import type { PublicationManager } from "./publication_manager.ts";
import type { KernelRunRecord } from "./records.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import { viewerCovers, viewerSubsumes, WHOLE_GRANT } from "./viewer_adapter.ts";
import { executionDigest } from "./views.ts";

const REVOKED = "当前账号权限或治理政策已变更，请重新运行分析";

/** What re-admitting a run established. */
interface Admission {
  run: KernelRunRecord;
  /** The publication and units the run was re-admitted on, for the caller. */
  ctx: RequestContext;
  /** The run's graph as `ctx` admits it now. */
  checked: CheckedGraph;
}

/** One of the caller's cards that passed live authorization. */
export interface OpenCard extends Admission {
  /** The caller on the live publication. */
  live: RequestContext;
  /** The run predates the live publication. */
  stale: boolean;
}

interface OpenOptions {
  live?: RequestContext;
  /** Re-admit a run whose publication is cleaned up on the live one instead of refusing it. */
  fallbackToCurrent?: boolean;
}

/**
 * The one way from a card id to what the card shows. Every action on a stored card opens it here,
 * so each is refused for the same reasons, before the action touches the card's data.
 */
export class CardAccess {
  private readonly store: KernelStore;
  private readonly publications: PublicationManager;
  private readonly contexts: RequestContexts;
  constructor(store: KernelStore, publications: PublicationManager, contexts: RequestContexts) {
    this.store = store;
    this.publications = publications;
    this.contexts = contexts;
  }

  /**
   * The context `principal` reads `run`'s view in: the run's own publication when
   * `allowHistorical`, else the live one, with the units of the shared view the run came from or
   * the recipe it computed.
   */
  async contextOf(
    principal: Principal,
    run: Pick<KernelRunRecord, "publication_version" | "governance" | "recipe">,
    current: KernelPackage,
    { allowHistorical = true, fallbackToCurrent = false } = {},
  ): Promise<RequestContext> {
    const artifactId = run.governance.artifact_id;
    const artifact = artifactId ? this.store.getArtifact(principal, artifactId) : undefined;
    const pkg = allowHistorical
      ? await this.publicationOf(run.publication_version, current, fallbackToCurrent)
      : current;
    return {
      ...this.contexts.on(principal, pkg, current, { artifact, recipe: run.recipe }),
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
    const reference = card.reference_run_id
      ? this.store.getRun(principal, card.reference_run_id)
      : undefined;
    return comparedRequest(runRequest(card), reference && runRequest(reference));
  }

  /**
   * Opens one of the caller's retained cards on two independent questions. Authorization: every run
   * behind the card must still be covered, or the card is refused. Freshness: a card whose run
   * predates the live publication opens as `stale`, and the action decides what that means.
   */
  async open(
    principal: Principal,
    cardId: string,
    { live: given, fallbackToCurrent = true }: OpenOptions = {},
  ): Promise<OpenCard> {
    const card = this.store.getRun(principal, cardId);
    const live = given ?? (await this.contexts.live(principal));
    const admission = await this.admit(principal, card, live.pkg, fallbackToCurrent);
    if (card.reference_run_id)
      await this.admit(
        principal,
        this.store.getRun(principal, card.reference_run_id),
        live.pkg,
        true,
      );
    return {
      ...admission,
      live,
      stale: card.publication_version !== live.pkg.manifest.vintage,
    };
  }

  /**
   * A stored payload is served only while the caller's current viewer of the run's view, grant and
   * `org_scope` together, covers the one it was produced under, the unit still passes the single admissibility boundary (`typeCheck`) under
   * the meet of its own publication's governance and the current one, and that check enforces no
   * suppression the run did not apply. On the run's own publication the logic closure must also be
   * unchanged: an in-place edit of a vintage, such as a rewritten `default_predicate`, voids its
   * runs.
   */
  private async admit(
    caller: Principal,
    run: KernelRunRecord,
    current: KernelPackage,
    fallbackToCurrent: boolean,
  ): Promise<Admission> {
    const ctx = await this.contextOf(caller, run, current, { fallbackToCurrent });
    const { governance, view_spec } = run;
    if (!viewerSubsumes(ctx.viewerFor(view_spec), run.viewer))
      throw kernelErrors.forbidden(REVOKED);
    const { catalog, manifest } = ctx.pkg;
    const check = typeCheck({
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
    const voided =
      manifest.vintage === run.publication_version &&
      governance.logic_digest !== executionDigest(run.unit, ctx.registry, catalog, view_spec);
    if (voided || !suppressionSubsumes(check.checked.suppression, governance.suppression))
      throw kernelErrors.forbidden(REVOKED);
    return { run, ctx, checked: check.checked };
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
  ): Promise<AttributionPayload> {
    const { payload, members } = this.store.getAttribution(principal, id);
    const live = given ?? (await this.contexts.live(principal));
    const admit = (runId: string) =>
      this.admit(principal, this.store.getRun(principal, runId), live.pkg, true);
    const runsOf = new Map<string, string[]>();
    for (const { dimension, run_id } of members)
      if (dimension === null) await admit(run_id);
      else runsOf.set(dimension, [...(runsOf.get(dimension) ?? []), run_id]);
    const columns = new Set(visibleSources(live).flatMap((s) => s.columns.map((c) => c.name)));
    const readable = async ({ key, status }: { key: string; status?: string }) => {
      if (!columns.has(key)) return false;
      const runs = runsOf.get(key) ?? [];
      if (!runs.length && (status === "explained" || status === "protected")) return false;
      try {
        for (const run of runs) await admit(run);
        return true;
      } catch (error) {
        if (error instanceof KernelError || error instanceof KernelRequestError) return false;
        throw error;
      }
    };
    const kept = async <T extends { key: string }>(entries: T[]) => {
      const verdicts = await Promise.all(entries.map(readable));
      return entries.filter((_, i) => verdicts[i]);
    };
    const [dimensions, unexplored] = [
      await kept(payload.dimensions),
      await kept(payload.unexplored),
    ];
    const redacted =
      payload.dimensions.length + payload.unexplored.length - dimensions.length - unexplored.length;
    return {
      ...payload,
      dimensions,
      unexplored,
      ...(redacted && { redacted_dimensions: redacted }),
    };
  }

  /** The verified payload of one of the caller's cards, and whether newer data is published. */
  async resolveCard(
    principal: Principal,
    cardId: string,
    live?: RequestContext,
  ): Promise<{ payload: CrystalBoxPayload; stale: boolean }> {
    const { run, stale } = await this.open(principal, cardId, { live });
    return { payload: run.payload, stale };
  }

  async getCrystalPayload(principal: Principal, cardId: string): Promise<CrystalBoxPayload> {
    return (await this.resolveCard(principal, cardId)).payload;
  }

  /**
   * What a conversation may still show: every card and recorded scope judged in one context. It
   * serves one request and is then dropped, since it resolves each card only once. An attribution
   * that lost a dimension is refused as a whole here, because the prose around it may speak of it.
   */
  async agentContext(principal: Principal) {
    const live = await this.contexts.live(principal);
    const viewer = live.viewerFor(WHOLE_GRANT);
    const cards = new Map<string, Promise<{ payload: CardPayload; stale: boolean }>>();
    const attribution = async (id: string) => {
      const payload = await this.openAttribution(principal, id, live);
      if (payload.redacted_dimensions) throw kernelErrors.forbidden(REVOKED);
      return { payload, stale: payload.publication_version !== live.pkg.manifest.vintage };
    };
    return {
      viewer,
      publication_version: live.pkg.manifest.vintage,
      covers: (recorded: unknown) => viewerCovers(viewer, recorded),
      resolveCard: (cardId: string) => {
        const card =
          cards.get(cardId) ??
          (isAttributionId(cardId)
            ? attribution(cardId)
            : this.resolveCard(principal, cardId, live));
        cards.set(cardId, card);
        return card;
      },
      /** A card as the model saw it. */
      modelView: (payload: CrystalBoxPayload) => formatQueryForAgent(payload),
      attributionView: (payload: AttributionPayload) => formatAttributionForAgent(payload),
      /** The sources the caller reads, which decide what a card admits next. */
      sources: () => visibleSources(live),
    };
  }
}
