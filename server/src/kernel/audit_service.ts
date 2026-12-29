import { compareUnitVersions, type KernelDiagnostic, KernelError } from "@pa/kernel";
import type { z } from "zod";
import { getUserProfiles } from "../core/auth.ts";
import type { RuntimeLifecycle } from "../platform/lifecycle.ts";
import type { Principal } from "../platform/principal.ts";
import type {
  AuditedView,
  AuditFriction,
  AuditLogEntry,
  AuditRequest,
  KernelAuditExport,
  KernelAuditOverview,
} from "../protocol/audit.ts";
import { findAccessPackNames } from "../storage/access_packs.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { describeKernelError, KernelRequestError, kernelErrors } from "./errors.ts";
import { actionOf, type ExecutionEnvelope, isAbort } from "./execution.ts";
import { AUDIT_EXPORT_MAX_ROWS, auditExportInput, auditOverviewInput, DAY_MS } from "./inputs.ts";
import type { PublicationManager } from "./publication_manager.ts";
import type { AuditFilter, KernelAuditEntry, KernelStore } from "./store.ts";

/** The id a request names under `key`, as far as it can be read before the request is validated. */
export function requestedId(raw: unknown, key: string): string | undefined {
  const value =
    typeof raw === "object" && raw !== null && Object.hasOwn(raw, key)
      ? (raw as Record<string, unknown>)[key]
      : undefined;
  return typeof value === "string" && value.length <= 200 ? value : undefined;
}

export type Audited<T> = { value: T; audit?: Partial<Omit<KernelAuditEntry, "user_id">> };
export type MaybeAudited<T> = Audited<T> | { value: T; audit: null };
export type AuditedAction = Omit<
  KernelAuditEntry,
  "user_id" | "outcome" | "channel" | "source" | "proposal_id"
>;

/** Control-plane metadata handles used to resolve audit identifiers into display titles. */
export interface AuditMetadataDeps {
  db: SqliteDatabase;
  publications: Pick<PublicationManager, "livePackage">;
}

type TargetNamespace = "user" | "access_pack" | "board" | "artifact" | "api_key" | "catalog";

function targetNamespaceOf(action: string): TargetNamespace {
  if (action.startsWith("user_")) return "user";
  if (action.startsWith("access_pack_")) return "access_pack";
  if (action.startsWith("board_")) return "board";
  if (action.startsWith("artifact_")) return "artifact";
  if (action.startsWith("api_key_")) return "api_key";
  return "catalog";
}

function requestMetrics(
  request: AuditRequest | undefined,
): readonly AuditedView["metrics"][number][] {
  if (!request) return [];
  if (request.kind === "records") return request.view.metrics;
  if (request.kind === "view" || request.kind === "attribution") {
    const refMetrics = Array.isArray(request.reference?.metrics) ? request.reference.metrics : [];
    return [...request.view.metrics, ...refMetrics];
  }
  return [];
}

function requestLocalUnitTitles(request: AuditRequest | undefined): Map<string, string> {
  const titles = new Map<string, string>();
  if (!request) return titles;
  const collect = (units: unknown) => {
    if (!Array.isArray(units)) return;
    for (const unit of units) {
      if (
        unit &&
        typeof unit === "object" &&
        typeof (unit as { id?: unknown }).id === "string" &&
        typeof (unit as { title?: unknown }).title === "string"
      ) {
        titles.set((unit as { id: string }).id, (unit as { title: string }).title);
      }
    }
  };
  if (request.kind === "records") collect(request.view.local_units);
  else if (request.kind === "view" || request.kind === "attribution") {
    collect(request.view.local_units);
    collect(request.reference?.local_units);
  }
  return titles;
}

/** A diagnostics-only rejection: returned to the caller for self-healing and audited as an error. */
export function rejected(
  diagnostics: KernelDiagnostic[],
  audit?: Partial<KernelAuditEntry>,
): Audited<{ ok: false; diagnostics: KernelDiagnostic[] }> {
  return {
    value: { ok: false, diagnostics },
    audit: { ...audit, outcome: "error", error_code: diagnostics[0]?.code ?? "KERNEL_DIAGNOSTICS" },
  };
}

/** Diagnostics thrown to the caller are audited under the same code as returned ones. */
function diagnosticsOf(error: unknown): KernelDiagnostic[] | undefined {
  if (error instanceof KernelError) return error.diagnostics;
  return error instanceof KernelRequestError && error.code === "KERNEL_DIAGNOSTICS"
    ? error.diagnostics
    : undefined;
}

export class AuditService {
  private readonly lifecycle: RuntimeLifecycle;
  private readonly store: KernelStore;
  private readonly now: () => Date;
  private readonly authDb?: SqliteDatabase;
  private readonly metadata?: AuditMetadataDeps;
  /** Actions whose outermost boundary has been crossed; boundaries inside it record nothing. */
  private readonly claimed = new WeakSet<ExecutionEnvelope>();
  /** What each action in flight last asked for, kept for the entry of one that fails. */
  private readonly probes = new WeakMap<ExecutionEnvelope, AuditRequest>();
  /** Computed audit facts for an action in flight, kept if a later step (such as presentation validation) rejects. */
  private readonly computed = new WeakMap<
    ExecutionEnvelope,
    Partial<Omit<KernelAuditEntry, "user_id" | "outcome" | "error_code">>
  >();
  constructor(
    store: KernelStore,
    now: () => Date,
    lifecycle: RuntimeLifecycle,
    authDb?: SqliteDatabase,
    metadata?: AuditMetadataDeps,
  ) {
    this.lifecycle = lifecycle;
    this.store = store;
    this.now = now;
    this.authDb = authDb;
    this.metadata = metadata;
  }
  /**
   * Notes what the action behind `envelope` asks for, once it is parsed and before anything decides
   * whether the caller may have it. An action that then fails is recorded with it, so a refused
   * probe leaves the same trace as a served one.
   */
  probing(envelope: ExecutionEnvelope, request: AuditRequest): void {
    this.probes.set(actionOf(envelope), request);
  }

  /**
   * Records already-computed audit facts (such as `run_id`, combined comparison `request`, row and
   * suppression counts, and accessed sources) on `envelope` so a subsequent rejection preserves
   * them in the action's single audit entry.
   */
  recording(
    envelope: ExecutionEnvelope,
    facts: Partial<Omit<KernelAuditEntry, "user_id" | "outcome" | "error_code">>,
  ): void {
    const action = actionOf(envelope);
    const current = this.computed.get(action);
    const mergedSources =
      current?.accessed_sources?.length || facts.accessed_sources?.length
        ? [
            ...new Set([...(current?.accessed_sources ?? []), ...(facts.accessed_sources ?? [])]),
          ].sort()
        : facts.accessed_sources;
    this.computed.set(action, {
      ...current,
      ...facts,
      ...(mergedSources !== undefined && { accessed_sources: mergedSources }),
    });
  }

  /** Merges data sources actually read during `envelope` so success, error and cancel all record them. */
  recordAccessedSources(envelope: ExecutionEnvelope, sources: Iterable<string>): void {
    const items = [...sources];
    if (!items.length) return;
    this.recording(envelope, { accessed_sources: items });
  }

  /** Data sources already recorded on `envelope`, for carrying plan-time reads into a proposal commit. */
  accessedSourcesOf(envelope: ExecutionEnvelope): string[] {
    return [...(this.computed.get(actionOf(envelope))?.accessed_sources ?? [])];
  }

  /**
   * The audit boundary of one caller action: it claims the action behind `envelope` and writes its
   * single entry. A boundary reached under an already claimed action only runs.
   */
  audited<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: AuditedAction,
    run: () => Promise<Audited<T>>,
  ): Promise<T> {
    return this.lifecycle.run(async () => {
      const action = actionOf(envelope);
      if (this.claimed.has(action)) return (await run()).value;
      this.claimed.add(action);
      return this.recorded(principal, envelope, entry, run, () => true);
    });
  }

  /** Records a call under `entry` only when it ended without crossing an audit boundary. */
  auditedUnlessClaimed<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: AuditedAction,
    run: () => Promise<MaybeAudited<T>>,
  ): Promise<T> {
    return this.lifecycle.run(() =>
      this.recorded(principal, envelope, entry, run, () => !this.claimed.has(actionOf(envelope))),
    );
  }

  private async recorded<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: AuditedAction,
    run: () => Promise<MaybeAudited<T>>,
    due: () => boolean,
  ): Promise<T> {
    const start = performance.now();
    const write = (audit: Partial<KernelAuditEntry>) => {
      if (!due()) return;
      const action = actionOf(envelope);
      const facts = this.computed.get(action);
      const probe = audit.outcome === "error" ? this.probes.get(action) : undefined;
      const mergedSources =
        facts?.accessed_sources?.length || audit.accessed_sources?.length
          ? [
              ...new Set([...(facts?.accessed_sources ?? []), ...(audit.accessed_sources ?? [])]),
            ].sort()
          : audit.accessed_sources;
      const request = audit.request ?? facts?.request ?? probe ?? entry.request;
      this.store.audit({
        outcome: "ok",
        user_id: principal.userId,
        channel: envelope.channel,
        source: envelope.source,
        proposal_id: envelope.proposalId,
        ...entry,
        ...facts,
        ...audit,
        ...(request !== undefined && { request }),
        ...(mergedSources !== undefined && { accessed_sources: mergedSources }),
        duration_ms: performance.now() - start,
      });
    };
    try {
      const { value, audit } = await run();
      if (audit !== null) write(audit ?? {});
      return value;
    } catch (error) {
      write({
        outcome: "error",
        error_code:
          envelope.signal?.aborted || isAbort(error)
            ? "ABORTED"
            : (diagnosticsOf(error)?.[0]?.code ?? describeKernelError(error).code),
      });
      throw error;
    }
  }

  /** Admin-only aggregates over `kernel_audit_log`. */
  getAuditOverview(principal: Principal, rawQuery: unknown = {}): KernelAuditOverview {
    this.adminOnly(principal);
    const { limit, offset, ...scope } = auditOverviewInput.parse(rawQuery ?? {});
    const overview = this.store.auditOverview({ ...this.scopeOf(scope), limit, offset });
    this.nameUsers([...overview.recent, ...overview.by_user]);
    overview.source_titles = this.resolveMetadata(principal, overview.recent, overview.friction);
    return overview;
  }

  /** Admin-only audit entries for export: one bounded read, newest first, itself audited. */
  async exportAuditEntries(
    principal: Principal,
    rawQuery: unknown = {},
    envelope: ExecutionEnvelope = {},
  ): Promise<KernelAuditExport> {
    return this.audited(principal, envelope, { action: "audit_export" }, async () => {
      this.adminOnly(principal);
      const { entries, total } = this.store.auditEntries(
        this.scopeOf(auditExportInput.parse(rawQuery ?? {})),
        AUDIT_EXPORT_MAX_ROWS,
      );
      this.nameUsers(entries);
      const source_titles = this.resolveMetadata(principal, entries);
      return {
        value: { entries, total, truncated: total > entries.length, source_titles },
        audit: { row_count: entries.length },
      };
    });
  }

  private adminOnly(principal: Principal): void {
    if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以查看审计用量");
  }

  private scopeOf({ days, ...filter }: z.output<typeof auditExportInput>): AuditFilter {
    return {
      ...filter,
      since: new Date(this.now().getTime() - days * DAY_MS).toISOString(),
    };
  }

  private nameUsers(rows: { user_id: string; user_name?: string; user_email?: string }[]): void {
    const profiles = getUserProfiles(
      this.authDb,
      rows.map((r) => r.user_id),
    );
    for (const row of rows) {
      const profile = profiles.get(row.user_id);
      row.user_name = profile?.name ?? "已注销用户";
      row.user_email = profile?.email ?? "";
    }
  }

  /**
   * Batch-resolves typed display titles for audit entries and friction groups strictly by action
   * namespace without reading personal data-plane queries or disclosing other users' private items.
   */
  private resolveMetadata(
    principal: Principal,
    entries: AuditLogEntry[],
    friction?: AuditFriction,
  ): Record<string, string> {
    const pkg = this.metadata?.publications.livePackage();
    const source_titles: Record<string, string> = pkg
      ? Object.fromEntries(Object.values(pkg.catalog.sources).map((s) => [s.id, s.title]))
      : {};

    const userTargetIds = new Set<string>();
    const packTargetIds = new Set<string>();
    const boardTargetIds = new Set<string>();
    const artifactTargetIds = new Set<string>();
    const catalogIds = new Set<string>();

    const collectTarget = (action: string, targetId: string) => {
      switch (targetNamespaceOf(action)) {
        case "user":
          userTargetIds.add(targetId);
          break;
        case "access_pack":
          packTargetIds.add(targetId);
          break;
        case "board":
          boardTargetIds.add(targetId);
          break;
        case "artifact":
          artifactTargetIds.add(targetId);
          break;
        case "catalog":
          catalogIds.add(targetId);
          break;
        case "api_key":
          break;
      }
    };

    for (const entry of entries) {
      if (entry.target_id) collectTarget(entry.action, entry.target_id);
      if (entry.unit_id) catalogIds.add(entry.unit_id);
      for (const m of requestMetrics(entry.request)) catalogIds.add(m.unit_id);
    }
    if (friction) {
      for (const item of friction.unknown_references) {
        if (item.target) collectTarget(item.action, item.target);
      }
      for (const item of friction.empty_queries) {
        if (item.unit_id) catalogIds.add(item.unit_id);
      }
    }

    const userTargets = userTargetIds.size
      ? getUserProfiles(this.authDb, [...userTargetIds])
      : new Map<string, { user_id: string; name: string; email: string }>();

    const packTargets =
      this.metadata && packTargetIds.size
        ? findAccessPackNames(this.metadata.db, [...packTargetIds])
        : new Map<string, string>();

    const boardTargets = new Map<string, string>();
    if (this.metadata && boardTargetIds.size) {
      const rows = this.metadata.db
        .prepare(
          `SELECT id, title FROM kernel_board
           WHERE id IN (SELECT value FROM json_each(?))
             AND (owner_id = ? OR (visibility = 'shared' AND archived_at IS NULL))`,
        )
        .all(JSON.stringify([...boardTargetIds]), principal.userId) as {
        id: string;
        title: string;
      }[];
      for (const row of rows) boardTargets.set(row.id, row.title);
    }

    const artifactTargets = new Map<string, string>();
    if (this.metadata && artifactTargetIds.size) {
      const rows = this.metadata.db
        .prepare(
          `SELECT id, title FROM kernel_artifact
           WHERE id IN (SELECT value FROM json_each(?))
             AND (owner_id = ? OR (visibility = 'shared' AND archived_at IS NULL))`,
        )
        .all(JSON.stringify([...artifactTargetIds]), principal.userId) as {
        id: string;
        title: string;
      }[];
      for (const row of rows) artifactTargets.set(row.id, row.title);
    }

    const catalogTitles = new Map<string, string>();
    const unitByVersion = new Map<string, string>();
    if (pkg) {
      for (const view of pkg.views) catalogTitles.set(view.id, view.title);
      for (const unit of pkg.units.toSorted(compareUnitVersions)) {
        unitByVersion.set(`${unit.id}@${unit.version}`, unit.title);
        catalogTitles.set(unit.id, unit.title);
      }
    }
    if (this.metadata && catalogIds.size) {
      const rows = this.metadata.db
        .prepare(
          `SELECT id, version, title FROM kernel_unit
           WHERE id IN (SELECT value FROM json_each(?))
             AND (space = 'certified' OR (space = 'personal' AND owner_id = ?))
           ORDER BY created_at ASC, rowid ASC`,
        )
        .all(JSON.stringify([...catalogIds]), principal.userId) as {
        id: string;
        version: string;
        title: string;
      }[];
      for (const row of rows) {
        unitByVersion.set(`${row.id}@${row.version}`, row.title);
        catalogTitles.set(row.id, row.title);
      }
    }

    const resolveCatalogTitle = (id: string, version?: string): string | undefined =>
      (version ? unitByVersion.get(`${id}@${version}`) : undefined) ?? catalogTitles.get(id);

    const resolveTargetTitle = (
      action: string,
      targetId: string,
      request?: AuditRequest,
    ): string | undefined => {
      switch (targetNamespaceOf(action)) {
        case "user":
          return userTargets.get(targetId)?.name;
        case "access_pack":
          return (
            packTargets.get(targetId) ??
            (request?.kind === "access_pack" ? request.pack_name : undefined)
          );
        case "board":
          return boardTargets.get(targetId);
        case "artifact":
          return artifactTargets.get(targetId);
        case "api_key":
          return undefined;
        case "catalog":
          return resolveCatalogTitle(targetId);
      }
    };

    for (const entry of entries) {
      const localTitles = requestLocalUnitTitles(entry.request);
      const resolveMetricTitle = (id: string, version?: string): string | undefined =>
        localTitles.get(id) ?? resolveCatalogTitle(id, version);
      if (entry.target_id) {
        const title = resolveTargetTitle(entry.action, entry.target_id, entry.request);
        if (title !== undefined) entry.target_title = title;
      }
      if (entry.unit_id) {
        const title = resolveMetricTitle(entry.unit_id, entry.unit_version);
        if (title !== undefined) entry.unit_title = title;
      }
      const metrics = requestMetrics(entry.request);
      if (metrics.length > 0) {
        const titles: Record<string, string> = {};
        let resolvedCount = 0;
        for (const m of metrics) {
          if (Object.hasOwn(titles, m.unit_id)) continue;
          const title = resolveMetricTitle(m.unit_id, m.version);
          if (title !== undefined) {
            titles[m.unit_id] = title;
            resolvedCount++;
          }
        }
        if (resolvedCount > 0) entry.metric_titles = titles;
      }
    }

    if (friction) {
      for (const item of friction.unknown_references) {
        if (!item.target) continue;
        const title = resolveTargetTitle(item.action, item.target);
        if (title !== undefined) item.target_title = title;
      }
      for (const item of friction.empty_queries) {
        if (!item.unit_id) continue;
        const title = resolveCatalogTitle(item.unit_id);
        if (title !== undefined) item.unit_title = title;
      }
    }

    return source_titles;
  }
}
