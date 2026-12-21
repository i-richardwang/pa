import { randomBytes } from "node:crypto";
import {
  KernelError,
  parseUnit,
  ViewSpecSchema,
  type ViewSpec,
  UnitRegistry,
  type AnalysisUnit,
  type ClockSpec,
  type CrystalBoxPayload,
  type QueryComparison,
  type KernelDiagnostic,
  type SuppressionContract,
  type TrustBadge,
  type ViewerContext,
} from "@pa/kernel";
import type {
  AuditCounts,
  AuditLogEntry,
  ClockPin,
  KernelAuditOverview,
  LogicPin,
  ScopedOrgScope,
  VintagePin,
} from "@pa/kernel/protocol";
import type { Principal } from "../platform/principal.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { kernelErrors } from "./errors.ts";

export type RunMode = "certified" | "compose" | "view";

/** Logic digest, suppression contract and viewport org filters a run executed under. */
export interface RunGovernanceSnapshot {
  artifact_id?: string;
  logic_digest: string;
  /** `CheckedGraph.suppression` at execution; absent on older rows, so their cards fail closed. */
  suppression?: SuppressionContract;
  /** Request-level viewport org filter active during execution; re-applied on card actions. */
  org_filter?: ScopedOrgScope;
  /** Additional chained viewport org filters when more than one filter was active. */
  org_filters?: ScopedOrgScope[];
}

/** Legacy or invalid persisted unit isolated instead of breaking workspace discovery. */
export interface QuarantinedUnit {
  id: string;
  version: string;
  title: string;
  diagnostics: KernelDiagnostic[];
}

export interface KernelRunRecord {
  view_spec?: ViewSpec;
  id: string;
  user_id: string;
  mode: RunMode;
  trust_badge: TrustBadge;
  unit: AnalysisUnit;
  clock: ClockSpec;
  params: Record<string, unknown>;
  publication_version: string;
  payload: CrystalBoxPayload;
  /** Viewer scope the payload was produced under; absent on pre-0008 legacy runs (fail closed). */
  viewer?: ViewerContext;
  /** Effective governance and logic digest at execution time; absent on legacy runs (fail closed). */
  governance?: RunGovernanceSnapshot;
  created_at: string;
  expires_at: string;
}

/** Logic pin; `params` travel with the logic because they parameterize the same unit. */
export interface KernelArtifactRecord {
  view_spec?: ViewSpec;
  id: string;
  owner_id: string;
  title: string;
  description?: string;
  visibility: "private" | "shared";
  logic_pin: LogicPin;
  vintage_pin: VintagePin;
  clock_pin: ClockPin;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface KernelAuditEntry {
  user_id: string;
  action: string;
  run_id?: string;
  unit_id?: string;
  unit_version?: string;
  publication_version?: string;
  sensitivity_tags?: string[];
  suppressed_cell_count?: number;
  censored_count?: number;
  row_count?: number;
  outcome: "ok" | "error";
  error_code?: string;
  duration_ms?: number;
}

export interface AuditFilter {
  /** ISO timestamp; entries before it are excluded. */
  since: string;
  user_id?: string;
  action?: string;
  outcome?: "ok" | "error";
  limit: number;
  offset: number;
}

type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v : undefined);
// bun:sqlite returns null and node:sqlite returns undefined for a missing row.
const exists = (row: unknown) => row !== undefined && row !== null;

function canReadSpace(principal: Principal, space: AnalysisUnit["space"], owner: string): boolean {
  if (space === "certified") return true;
  if (space === "project") return principal.role !== "viewer" || owner === principal.userId;
  return owner === principal.userId;
}

function toArtifact(row: Row): KernelArtifactRecord {
  return {
    id: String(row.id),
    ...(row.view_spec_json
      ? { view_spec: ViewSpecSchema.parse(JSON.parse(String(row.view_spec_json))) }
      : {}),
    owner_id: String(row.owner_id),
    title: String(row.title),
    ...(text(row.description) && { description: text(row.description) }),
    visibility: row.visibility === "shared" ? "shared" : "private",
    logic_pin: JSON.parse(String(row.logic_pin_json)) as LogicPin,
    vintage_pin: JSON.parse(String(row.vintage_pin_json)) as VintagePin,
    clock_pin: JSON.parse(String(row.clock_pin_json)) as ClockPin,
    archived_at: text(row.archived_at) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/** Kernel persistence. Every statement is parameterized; employee-level records are never stored. */
export class KernelStore {
  private readonly db: SqliteDatabase;
  private readonly now: () => Date;

  constructor(db: SqliteDatabase, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  /**
   * Loads the principal's unit registry while isolating legacy/invalid database rows (such as
   * pre-v3.3 certified units with unpinned calls) so database upgrades never break discovery.
   */
  loadResolver(
    principal: Principal,
    baseUnits: readonly AnalysisUnit[],
  ): { registry: UnitRegistry; quarantined: QuarantinedUnit[] } {
    const registry = new UnitRegistry();
    const quarantined: QuarantinedUnit[] = [];
    for (const unit of baseUnits) registry.register(unit);
    const rows = this.db
      .prepare(
        "SELECT id, version, title, space, owner_id, unit_json FROM kernel_unit WHERE space = 'certified' OR space = 'project' OR owner_id = ? ORDER BY created_at, rowid",
      )
      .all(principal.userId) as Row[];
    for (const row of rows) {
      const space = row.space as AnalysisUnit["space"];
      if (!canReadSpace(principal, space, String(row.owner_id))) continue;
      try {
        registry.register(parseUnit(JSON.parse(String(row.unit_json))));
      } catch (error) {
        if (!(error instanceof KernelError)) throw error;
        quarantined.push({
          id: String(row.id),
          version: String(row.version),
          title: String(row.title),
          diagnostics: error.diagnostics,
        });
      }
    }
    return { registry, quarantined };
  }

  /**
   * Resolver over the units the principal may read: certified units (package then database),
   * project units for analysts and admins, and only the principal's own personal units.
   */
  resolverFor(principal: Principal, baseUnits: readonly AnalysisUnit[]): UnitRegistry {
    return this.loadResolver(principal, baseUnits).registry;
  }

  /**
   * Resolver scoped to a single authorized artifact: includes the shared artifact's own pinned
   * personal/project unit without leaking other users' personal units into general discovery.
   */
  resolverForArtifact(
    principal: Principal,
    artifact: KernelArtifactRecord,
    baseUnits: readonly AnalysisUnit[],
  ): UnitRegistry {
    const { registry } = this.loadResolver(principal, baseUnits);
    if (artifact.visibility !== "shared" || artifact.owner_id === principal.userId) return registry;
    const ids = artifact.view_spec?.metrics.map((m) => m.unit_id) ?? [artifact.logic_pin.unit_id];
    for (const id of new Set(ids)) {
      const rows = this.db
        .prepare(
          "SELECT unit_json FROM kernel_unit WHERE id = ? AND owner_id = ? AND space IN ('personal', 'project') ORDER BY created_at, rowid",
        )
        .all(id, artifact.owner_id) as Row[];
      for (const row of rows) {
        try {
          registry.register(parseUnit(JSON.parse(String(row.unit_json))));
        } catch (error) {
          if (!(error instanceof KernelError)) throw error;
        }
      }
    }
    return registry;
  }

  certifiedUnitCount(): number {
    const row = this.db
      .prepare("SELECT count(*) AS n FROM kernel_unit WHERE space = 'certified'")
      .get() as Row;
    return Number(row.n);
  }

  personalIdentity(owner: string, baseUnits: readonly AnalysisUnit[], hint?: string) {
    if (hint) {
      const own = this.db
        .prepare("SELECT version FROM kernel_unit WHERE owner_id=? AND id=? AND space='personal'")
        .all(owner, hint) as Row[];
      if (own.length) {
        const highest = own.reduce((max, row) => {
          const value = String(row.version);
          return /^\d+$/.test(value) && BigInt(value) > max ? BigInt(value) : max;
        }, 0n);
        return { id: hint, version: String(highest + 1n) };
      }
    }
    const used = this.db.prepare("SELECT 1 FROM kernel_unit WHERE id=? LIMIT 1");
    let id: string;
    do {
      id = hint
        ? `${hint}_${randomBytes(3).toString("hex")}`
        : `m_${randomBytes(4).toString("hex")}`;
    } while (baseUnits.some((u) => u.id === id) || exists(used.get(id)));
    return { id, version: "1" };
  }

  /** Registers an immutable unit version; a unit id keeps the space of its first version. */
  registerUnit(ownerId: string, unit: AnalysisUnit, baseUnits: readonly AnalysisUnit[]): void {
    const spaces = new Set([
      ...baseUnits.filter((u) => u.id === unit.id).map((u) => u.space),
      ...(
        this.db.prepare("SELECT DISTINCT space FROM kernel_unit WHERE id = ?").all(unit.id) as Row[]
      ).map((r) => String(r.space)),
    ]);
    if ([...spaces].some((s) => s !== unit.space))
      throw kernelErrors.conflict(`单元「${unit.id}」已登记在其他空间，请使用新的单元 ID`);
    const taken =
      baseUnits.some((u) => u.id === unit.id && u.version === unit.version) ||
      exists(
        this.db
          .prepare("SELECT 1 FROM kernel_unit WHERE id = ? AND version = ?")
          .get(unit.id, unit.version),
      );
    if (taken)
      throw kernelErrors.conflict(
        `单元「${unit.id}」的版本 ${unit.version} 已存在，已登记版本不可变`,
      );
    this.db
      .prepare(
        "INSERT INTO kernel_unit(id, version, space, status, owner_id, title, description, parent_id, parent_version, unit_json, assertions_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        unit.id,
        unit.version,
        unit.space,
        unit.status,
        ownerId,
        unit.title,
        unit.description ?? null,
        unit.lineage?.parent_id ?? null,
        unit.lineage?.parent_version ?? null,
        JSON.stringify(unit),
        JSON.stringify(unit.assertions ?? []),
        this.now().toISOString(),
      );
  }

  insertRun(
    run: Omit<KernelRunRecord, "created_at" | "viewer" | "governance"> & {
      viewer: ViewerContext;
      governance: RunGovernanceSnapshot &
        Required<Pick<RunGovernanceSnapshot, "logic_digest" | "suppression">>;
    },
  ): void {
    this.db
      .prepare(
        "INSERT INTO kernel_run(id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, viewer_json, governance_json, view_spec_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        run.id,
        run.user_id,
        run.mode,
        run.trust_badge,
        run.unit.id,
        run.unit.version,
        run.publication_version,
        JSON.stringify(run.unit),
        JSON.stringify(run.clock),
        JSON.stringify(run.params),
        JSON.stringify(run.payload),
        JSON.stringify(run.viewer),
        JSON.stringify(run.governance),
        JSON.stringify(run.view_spec) ?? null,
        this.now().toISOString(),
        run.expires_at,
      );
  }

  attachComparison(userId: string, runId: string, comparison: QueryComparison): void {
    const result = this.db
      .prepare(
        "UPDATE kernel_run SET payload_json=json_set(payload_json, '$.comparison',json(?)) WHERE id=? AND user_id=? AND expires_at>? RETURNING id",
      )
      .get(JSON.stringify(comparison), runId, userId, this.now().toISOString());
    if (!result) throw kernelErrors.notFound("分析结果不存在或已过期，请重新运行分析");
  }

  /** Returns the caller's own unexpired run; anything else is indistinguishable from missing. */
  getRun(principal: Principal, runId: string): KernelRunRecord {
    const run = this.findRun(principal, runId);
    if (!run) throw kernelErrors.notFound("分析结果不存在或已过期，请重新运行分析");
    return run;
  }
  findRun(principal: Principal, runId: string): KernelRunRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM kernel_run WHERE id = ? AND user_id = ? AND expires_at > ?")
      .get(runId, principal.userId, this.now().toISOString()) as Row | undefined | null;
    if (!row) return;
    return {
      id: String(row.id),
      ...(row.view_spec_json
        ? { view_spec: ViewSpecSchema.parse(JSON.parse(String(row.view_spec_json))) }
        : {}),
      user_id: String(row.user_id),
      mode: row.mode === "fork" ? "compose" : (row.mode as RunMode),
      trust_badge: row.trust_badge as TrustBadge,
      unit: parseUnit(JSON.parse(String(row.unit_json))),
      clock: JSON.parse(String(row.clock_json)) as ClockSpec,
      params: JSON.parse(String(row.params_json)) as Record<string, unknown>,
      publication_version: String(row.publication_version),
      payload: JSON.parse(String(row.payload_json)) as CrystalBoxPayload,
      ...(row.viewer_json ? { viewer: JSON.parse(String(row.viewer_json)) as ViewerContext } : {}),
      ...(row.governance_json
        ? { governance: JSON.parse(String(row.governance_json)) as RunGovernanceSnapshot }
        : {}),
      created_at: String(row.created_at),
      expires_at: String(row.expires_at),
    };
  }

  insertArtifact(
    artifact: Omit<KernelArtifactRecord, "archived_at" | "created_at" | "updated_at">,
  ): KernelArtifactRecord {
    const at = this.now().toISOString();
    this.db
      .prepare(
        "INSERT INTO kernel_artifact(id, owner_id, title, description, visibility, logic_pin_json, vintage_pin_json, clock_pin_json, view_spec_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        artifact.id,
        artifact.owner_id,
        artifact.title,
        artifact.description ?? null,
        artifact.visibility,
        JSON.stringify(artifact.logic_pin),
        JSON.stringify(artifact.vintage_pin),
        JSON.stringify(artifact.clock_pin),
        JSON.stringify(artifact.view_spec) ?? null,
        at,
        at,
      );
    return { ...artifact, archived_at: null, created_at: at, updated_at: at };
  }

  /** Owner or shared artifacts only; archived ones stay readable to their owner. */
  findArtifact(principal: Principal, id: string): KernelArtifactRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM kernel_artifact WHERE id = ? AND (owner_id = ? OR (visibility = 'shared' AND archived_at IS NULL))",
      )
      .get(id, principal.userId) as Row | undefined | null;
    return row ? toArtifact(row) : undefined;
  }

  getArtifact(principal: Principal, id: string): KernelArtifactRecord {
    const artifact = this.findArtifact(principal, id);
    if (!artifact) throw kernelErrors.notFound("分析制品不存在或无权访问");
    return artifact;
  }

  /**
   * Replaces the pins of an artifact `ownerId` owns; anyone else's artifact is untouched. Callers
   * wrap related writes in one `transaction`.
   */
  updateArtifactPins(
    ownerId: string,
    update: Pick<
      KernelArtifactRecord,
      "id" | "logic_pin" | "vintage_pin" | "clock_pin" | "view_spec"
    >,
  ): void {
    this.db
      .prepare(
        "UPDATE kernel_artifact SET logic_pin_json = ?, vintage_pin_json = ?, clock_pin_json = ?, view_spec_json = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
      )
      .run(
        JSON.stringify(update.logic_pin),
        JSON.stringify(update.vintage_pin),
        JSON.stringify(update.clock_pin),
        JSON.stringify(update.view_spec) ?? null,
        this.now().toISOString(),
        update.id,
        ownerId,
      );
  }

  listArtifacts(principal: Principal, search?: string): KernelArtifactRecord[] {
    const pattern = `%${(search ?? "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return (
      this.db
        .prepare(
          "SELECT * FROM kernel_artifact WHERE archived_at IS NULL AND (owner_id = ? OR visibility = 'shared') AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id LIMIT 200",
        )
        .all(principal.userId, pattern) as Row[]
    ).map(toArtifact);
  }

  archiveArtifact(principal: Principal, id: string): KernelArtifactRecord {
    const artifact = this.getArtifact(principal, id);
    if (artifact.owner_id !== principal.userId)
      throw kernelErrors.forbidden("只有制品所有者可以归档该制品");
    const at = this.now().toISOString();
    this.db
      .prepare(
        "UPDATE kernel_artifact SET archived_at = COALESCE(archived_at, ?), updated_at = ? WHERE id = ? AND owner_id = ?",
      )
      .run(at, at, id, principal.userId);
    return this.getArtifact(principal, id);
  }

  /** Audit aggregates over `[since, now]`, newest entries first; rows carry identifiers only. */
  auditOverview(filter: AuditFilter): KernelAuditOverview {
    const where =
      "created_at >= ? AND (? IS NULL OR user_id = ?) AND (? IS NULL OR action = ?) AND (? IS NULL OR outcome = ?)";
    const args = [
      filter.since,
      filter.user_id ?? null,
      filter.user_id ?? null,
      filter.action ?? null,
      filter.action ?? null,
      filter.outcome ?? null,
      filter.outcome ?? null,
    ];
    const counts =
      "count(*) AS count, count(*) FILTER (WHERE outcome = 'error') AS errors, coalesce(round(avg(duration_ms)), 0) AS avg_duration_ms";
    const grouped = <K extends "user_id" | "action">(key: K) =>
      (
        this.db
          .prepare(
            `SELECT ${key}, ${counts} FROM kernel_audit_log WHERE ${where} GROUP BY ${key} ORDER BY count DESC, ${key}`,
          )
          .all(...args) as (AuditCounts & Record<K, string>)[]
      ).map((g) => ({
        ...g,
        count: Number(g.count),
        errors: Number(g.errors),
        avg_duration_ms: Number(g.avg_duration_ms),
      }));
    const overview = this.db
      .prepare(
        `SELECT ${counts}, count(DISTINCT user_id) AS active_users FROM kernel_audit_log WHERE ${where}`,
      )
      .get(...args) as KernelAuditOverview["overview"];
    const recent = (
      this.db
        .prepare(
          `SELECT * FROM kernel_audit_log WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
        )
        .all(...args, filter.limit, filter.offset) as Row[]
    ).map(
      (r): AuditLogEntry => ({
        id: Number(r.id),
        user_id: String(r.user_id),
        action: String(r.action),
        ...(text(r.run_id) && { run_id: text(r.run_id) }),
        ...(text(r.unit_id) && { unit_id: text(r.unit_id), unit_version: text(r.unit_version) }),
        ...(text(r.publication_version) && {
          publication_version: text(r.publication_version),
        }),
        sensitivity_tags: JSON.parse(String(r.sensitivity_tags_json)) as string[],
        suppressed_cell_count: Number(r.suppressed_cell_count),
        censored_count: Number(r.censored_count),
        row_count: r.row_count === null || r.row_count === undefined ? null : Number(r.row_count),
        outcome: r.outcome === "error" ? "error" : "ok",
        error_code: text(r.error_code) ?? null,
        duration_ms:
          r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms),
        created_at: String(r.created_at),
      }),
    );
    return {
      overview: {
        count: Number(overview.count),
        errors: Number(overview.errors),
        avg_duration_ms: Number(overview.avg_duration_ms),
        active_users: Number(overview.active_users),
      },
      by_user: grouped("user_id"),
      by_action: grouped("action"),
      error_groups: (
        this.db
          .prepare(
            `SELECT action, error_code, count(*) AS count, max(created_at) AS last_seen FROM kernel_audit_log WHERE ${where} AND outcome = 'error' GROUP BY action, error_code ORDER BY count DESC, last_seen DESC, action`,
          )
          .all(...args) as Row[]
      ).map((r) => ({
        action: String(r.action),
        error_code: text(r.error_code) ?? null,
        count: Number(r.count),
        last_seen: String(r.last_seen),
      })),
      recent,
      recent_total: Number(overview.count),
    };
  }

  audit(entry: KernelAuditEntry): void {
    this.db
      .prepare(
        "INSERT INTO kernel_audit_log(user_id, action, run_id, unit_id, unit_version, publication_version, sensitivity_tags_json, suppressed_cell_count, censored_count, row_count, outcome, error_code, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        entry.user_id,
        entry.action,
        entry.run_id ?? null,
        entry.unit_id ?? null,
        entry.unit_version ?? null,
        entry.publication_version ?? null,
        JSON.stringify(entry.sensitivity_tags ?? []),
        entry.suppressed_cell_count ?? 0,
        entry.censored_count ?? 0,
        entry.row_count ?? null,
        entry.outcome,
        entry.error_code ?? null,
        entry.duration_ms === undefined ? null : Math.round(entry.duration_ms),
        this.now().toISOString(),
      );
  }
}
