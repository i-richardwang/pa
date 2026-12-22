import {
  type CheckedGraph,
  type CrystalBoxPayload,
  suppressionSubsumes,
  typeCheck,
} from "@pa/kernel";
import type { OrgScope, ScopedOrgScope } from "@pa/kernel/protocol";
import { validateOrgSelection } from "../platform/governance.ts";
import { narrowPrincipal, type Principal } from "../platform/principal.ts";
import type { KernelPackage } from "./catalog_loader.ts";
import { KernelRequestError, kernelErrors } from "./errors.ts";
import type { PublicationManager } from "./publication_manager.ts";
import type { KernelRunRecord, RunGovernanceSnapshot } from "./records.ts";
import type { RequestContext, RequestContexts } from "./request_context.ts";
import type { KernelStore } from "./store.ts";
import { policyForViewer, viewerCovers, viewerSubsumes } from "./viewer_adapter.ts";
import { digestCurrent } from "./views.ts";

/** The viewport org filters a run executed under, in the order they were applied. */
export function savedOrgFilters(governance?: RunGovernanceSnapshot): ScopedOrgScope[] {
  return [
    ...(governance?.org_filter ? [governance.org_filter] : []),
    ...(governance?.org_filters ?? []),
  ];
}

const REVOKED = "当前账号权限或治理政策已变更，请重新运行分析";

type GovernedRun = KernelRunRecord & Required<Pick<KernelRunRecord, "viewer" | "governance">>;

/** What re-admitting a run established. */
interface Admission {
  run: GovernedRun;
  /** The caller under the organization scope the run executed in. */
  principal: Principal;
  /** The publication and units the run was re-admitted on, for `principal`. */
  ctx: RequestContext;
  /** The run's graph as `ctx` admits it now. */
  checked: CheckedGraph;
}

/** One of the caller's cards that passed live authorization. */
export interface OpenCard extends Admission {
  /** The caller, unnarrowed, on the live publication. */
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
   * `allowHistorical`, else the live one, with the units of the shared view the run came from.
   */
  async contextOf(
    principal: Principal,
    run: Pick<KernelRunRecord, "publication_version" | "governance">,
    current: KernelPackage,
    { allowHistorical = true, fallbackToCurrent = false } = {},
  ): Promise<RequestContext> {
    const artifactId = run.governance?.artifact_id;
    const artifact = artifactId ? this.store.getArtifact(principal, artifactId) : undefined;
    const pkg = allowHistorical
      ? await this.publicationOf(run.publication_version, current, fallbackToCurrent)
      : current;
    return {
      ...this.contexts.on(principal, pkg, current, { artifact }),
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
   * A stored payload is served only while the caller's current scope covers the one it was
   * produced under, the unit still passes the single admissibility boundary (`typeCheck`) under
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
    const principal = narrowPrincipal(caller, savedOrgFilters(run.governance));
    const ctx = await this.contextOf(principal, run, current, { fallbackToCurrent });
    const { viewer, governance } = run;
    if (!viewer || !governance?.suppression || !viewerSubsumes(ctx.viewer, viewer))
      throw kernelErrors.forbidden(REVOKED);
    const { catalog, manifest } = ctx.pkg;
    const check = typeCheck({
      unit: run.unit,
      catalog,
      policy: ctx.policy,
      registry: ctx.registry,
      viewer: ctx.analysis,
      clock: run.clock,
      manifest,
      params: run.params,
      require_aggregated: true,
    });
    if (!check.ok) throw kernelErrors.forbidden(REVOKED, check.diagnostics);
    const voided =
      manifest.vintage === run.publication_version &&
      !digestCurrent(governance.logic_digest, run.unit, ctx.registry, catalog, run.view_spec);
    if (voided || !suppressionSubsumes(check.checked.suppression, governance.suppression))
      throw kernelErrors.forbidden(REVOKED);
    return { run: { ...run, viewer, governance }, principal, ctx, checked: check.checked };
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

  /** What a conversation may still show: every card and recorded scope judged in one context. */
  async agentContext(principal: Principal) {
    const live = await this.contexts.live(principal);
    return {
      viewer: live.viewer,
      covers: (recorded: unknown) => viewerCovers(live.viewer, recorded),
      resolveCard: async (cardId: string, scope?: OrgScope) => {
        if (scope?.kind === "scoped") {
          const { pkg, policy, analysis } = live;
          const visible = policyForViewer(pkg.catalog, policy, analysis);
          const sources = new Set(Object.keys(visible.sources));
          validateOrgSelection(scope, pkg.orgDirectory.visibleDirectory(principal, sources));
        }
        return this.resolveCard(principal, cardId, live);
      },
    };
  }
}
