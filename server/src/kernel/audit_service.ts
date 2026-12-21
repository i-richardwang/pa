import type { KernelDiagnostic } from "@pa/kernel";
import type { KernelAuditExport, KernelAuditOverview } from "@pa/kernel/protocol";
import type { z } from "zod";
import { getUserProfiles } from "../core/auth.ts";
import type { Principal } from "../platform/principal.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { describeKernelError, kernelErrors } from "./errors.ts";
import { isAbort } from "./execution_signal.ts";
import { AUDIT_EXPORT_MAX_ROWS, auditExportInput, auditOverviewInput, DAY_MS } from "./inputs.ts";
import type { AuditFilter, KernelAuditEntry, KernelStore } from "./store.ts";

/** Best-effort id for the audit trail, including validation failures. */
export function runIdOf(raw: unknown): string | undefined {
  return typeof raw === "object" &&
    raw !== null &&
    "run_id" in raw &&
    typeof raw.run_id === "string"
    ? raw.run_id
    : undefined;
}

export type Audited<T> = { value: T; audit?: Partial<Omit<KernelAuditEntry, "user_id">> };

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

export class AuditService {
  private readonly store: KernelStore;
  private readonly now: () => Date;
  private readonly authDb?: SqliteDatabase;
  constructor(store: KernelStore, now: () => Date, authDb?: SqliteDatabase) {
    this.store = store;
    this.now = now;
    this.authDb = authDb;
  }
  async audited<T>(
    principal: Principal,
    entry: Omit<KernelAuditEntry, "user_id" | "outcome">,
    run: () => Promise<Audited<T>>,
  ): Promise<T> {
    const start = performance.now();
    try {
      const { value, audit } = await run();
      this.store.audit({
        user_id: principal.userId,
        outcome: "ok",
        ...entry,
        ...audit,
        duration_ms: performance.now() - start,
      });
      return value;
    } catch (error) {
      this.store.audit({
        user_id: principal.userId,
        ...entry,
        outcome: "error",
        error_code: isAbort(error) ? "ABORTED" : describeKernelError(error).code,
        duration_ms: performance.now() - start,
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

  /** Admin-only audit entries for export: one bounded read, newest first. */
  exportAuditEntries(principal: Principal, rawQuery: unknown = {}): KernelAuditExport {
    this.adminOnly(principal);
    const { entries, total } = this.store.auditEntries(
      this.scopeOf(auditExportInput.parse(rawQuery ?? {})),
      AUDIT_EXPORT_MAX_ROWS,
    );
    this.nameUsers(entries);
    return { entries, total, truncated: total > entries.length };
  }

  private adminOnly(principal: Principal): void {
    if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以查看审计用量");
  }

  private scopeOf({ days, pii_only, ...filter }: z.output<typeof auditExportInput>): AuditFilter {
    return {
      ...filter,
      action: pii_only ? "inspect_records" : filter.action,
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
