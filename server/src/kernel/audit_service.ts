import { type KernelDiagnostic, KernelError } from "@pa/kernel";
import type { z } from "zod";
import { getUserProfiles } from "../core/auth.ts";
import type { Principal } from "../platform/principal.ts";
import type { AuditRequest, KernelAuditExport, KernelAuditOverview } from "../protocol/audit.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { describeKernelError, KernelRequestError, kernelErrors } from "./errors.ts";
import { actionOf, type ExecutionEnvelope, isAbort } from "./execution.ts";
import { AUDIT_EXPORT_MAX_ROWS, auditExportInput, auditOverviewInput, DAY_MS } from "./inputs.ts";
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
export type AuditedAction = Omit<
  KernelAuditEntry,
  "user_id" | "outcome" | "channel" | "source" | "proposal_id"
>;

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
  private readonly store: KernelStore;
  private readonly now: () => Date;
  private readonly authDb?: SqliteDatabase;
  /** Actions whose outermost boundary has been crossed; boundaries inside it record nothing. */
  private readonly claimed = new WeakSet<ExecutionEnvelope>();
  /** What each action in flight last asked for, kept for the entry of one that fails. */
  private readonly probes = new WeakMap<ExecutionEnvelope, AuditRequest>();
  /** Computed audit facts for an action in flight, kept if a later step (such as presentation validation) rejects. */
  private readonly computed = new WeakMap<
    ExecutionEnvelope,
    Partial<Omit<KernelAuditEntry, "user_id" | "outcome" | "error_code">>
  >();
  constructor(store: KernelStore, now: () => Date, authDb?: SqliteDatabase) {
    this.store = store;
    this.now = now;
    this.authDb = authDb;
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
   * suppression counts) on `envelope` so a subsequent rejection preserves them in the action's
   * single audit entry.
   */
  recording(
    envelope: ExecutionEnvelope,
    facts: Partial<Omit<KernelAuditEntry, "user_id" | "outcome" | "error_code">>,
  ): void {
    this.computed.set(actionOf(envelope), facts);
  }

  /**
   * The audit boundary of one caller action: it claims the action behind `envelope` and writes its
   * single entry. A boundary reached under an already claimed action only runs.
   */
  async audited<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: AuditedAction,
    run: () => Promise<Audited<T>>,
  ): Promise<T> {
    const action = actionOf(envelope);
    if (this.claimed.has(action)) return (await run()).value;
    this.claimed.add(action);
    return this.recorded(principal, envelope, entry, run, () => true);
  }

  /** Records a call under `entry` only when it ended without crossing an audit boundary. */
  async auditedUnlessClaimed<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: AuditedAction,
    run: () => Promise<Audited<T>>,
  ): Promise<T> {
    return this.recorded(
      principal,
      envelope,
      entry,
      run,
      () => !this.claimed.has(actionOf(envelope)),
    );
  }

  private async recorded<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: AuditedAction,
    run: () => Promise<Audited<T>>,
    due: () => boolean,
  ): Promise<T> {
    const start = performance.now();
    const write = (audit: Partial<KernelAuditEntry>) => {
      if (!due()) return;
      const probe = audit.outcome === "error" ? this.probes.get(actionOf(envelope)) : undefined;
      this.store.audit({
        outcome: "ok",
        user_id: principal.userId,
        channel: envelope.channel,
        source: envelope.source,
        proposal_id: envelope.proposalId,
        ...entry,
        ...(probe && { request: probe }),
        ...audit,
        duration_ms: performance.now() - start,
      });
    };
    try {
      const { value, audit } = await run();
      write(audit ?? {});
      return value;
    } catch (error) {
      const facts = this.computed.get(actionOf(envelope));
      write({
        ...facts,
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
      return {
        value: { entries, total, truncated: total > entries.length },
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
}
