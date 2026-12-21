import type { KernelDiagnostic } from "@pa/kernel";
import type { KernelAuditOverview } from "@pa/kernel/protocol";
import { getUserProfiles } from "../core/auth.ts";
import type { Principal } from "../platform/principal.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { describeKernelError, kernelErrors } from "./errors.ts";
import { auditOverviewInput, DAY_MS } from "./inputs.ts";
import type { KernelAuditEntry, KernelStore } from "./store.ts";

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
        error_code: describeKernelError(error).code,
        duration_ms: performance.now() - start,
      });
      throw error;
    }
  }

  /** Admin-only aggregates over `kernel_audit_log`. */
  getAuditOverview(principal: Principal, rawQuery: unknown = {}): KernelAuditOverview {
    if (principal.role !== "admin") throw kernelErrors.forbidden("只有管理员可以查看审计用量");
    const { days, pii_only, ...filter } = auditOverviewInput.parse(rawQuery ?? {});
    const overview = this.store.auditOverview({
      ...filter,
      action: pii_only ? "inspect_records" : filter.action,
      since: new Date(this.now().getTime() - days * DAY_MS).toISOString(),
    });

    const profiles = getUserProfiles(
      this.authDb,
      overview.by_user.map((u) => u.user_id),
    );
    for (const row of [...overview.recent, ...overview.by_user]) {
      const profile = profiles.get(row.user_id);
      row.user_name = profile?.name ?? "已注销用户";
      row.user_email = profile?.email ?? "";
    }
    return overview;
  }
}
