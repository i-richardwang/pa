import {
  KernelError,
  parseUnit,
  UnitRegistry,
  type AnalysisUnit,
  type ClockSpec,
  type CrystalBoxPayload,
  type KernelDiagnostic,
  type SavedArtifactSpec,
  type TrustBadge,
  type ViewerContext,
} from "@pa/kernel";
import type { Principal } from "../engine/access_control.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { kernelErrors } from "./errors.ts";

export type RunMode = "certified" | "fork" | "compose";

/** Governance and closure snapshot effective when a run executed. */
export interface RunGovernanceSnapshot {
  logic_digest: string;
  source_k: Record<string, number>;
  source_columns?: Record<string, string[]>;
  /** Per-aggregate HAVING `min_support.k` enforced when producing the cached payload (0 when none). */
  min_support?: Record<string, number>;
}

/** Legacy or invalid persisted unit isolated instead of breaking workspace discovery. */
export interface QuarantinedUnit {
  id: string;
  version: string;
  title: string;
  diagnostics: KernelDiagnostic[];
}

export interface KernelRunRecord {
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
export interface LogicPin {
  mode: "pinned" | "follow";
  unit_id: string;
  unit_version: string;
  unit_status: AnalysisUnit["status"];
  params: Record<string, unknown>;
  /** `logicDigest` of the unit's closure (callees and source specs) when saved. */
  logic_digest: string;
}
export interface VintagePin {
  mode: "pinned" | "latest";
  publication_version: string;
  effective_watermarks: Record<string, string>;
}
export interface ClockPin {
  mode: "fixed" | "relative";
  clock_spec: ClockSpec;
  relative?: Extract<SavedArtifactSpec["clock_pin"], { mode: "relative" }>["spec"];
  resolved_points: string[];
}

export interface KernelArtifactRecord {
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
    if (
      artifact.visibility === "shared" &&
      artifact.owner_id !== principal.userId &&
      !registry.resolve(artifact.logic_pin.unit_id, artifact.logic_pin.unit_version)
    ) {
      const rows = this.db
        .prepare(
          "SELECT unit_json FROM kernel_unit WHERE id = ? AND owner_id = ? ORDER BY created_at, rowid",
        )
        .all(artifact.logic_pin.unit_id, artifact.owner_id) as Row[];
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
      governance: RunGovernanceSnapshot;
    },
  ): void {
    this.db
      .prepare(
        "INSERT INTO kernel_run(id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, viewer_json, governance_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
        this.now().toISOString(),
        run.expires_at,
      );
  }

  /** Returns the caller's own unexpired run; anything else is indistinguishable from missing. */
  getRun(principal: Principal, runId: string): KernelRunRecord {
    const row = this.db
      .prepare("SELECT * FROM kernel_run WHERE id = ? AND user_id = ? AND expires_at > ?")
      .get(runId, principal.userId, this.now().toISOString()) as Row | undefined | null;
    if (!row) throw kernelErrors.notFound("分析结果不存在或已过期，请重新运行分析");
    return {
      id: String(row.id),
      user_id: String(row.user_id),
      mode: row.mode as RunMode,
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
        "INSERT INTO kernel_artifact(id, owner_id, title, description, visibility, logic_pin_json, vintage_pin_json, clock_pin_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
        at,
        at,
      );
    return { ...artifact, archived_at: null, created_at: at, updated_at: at };
  }

  /** Owner or shared artifacts only; archived ones stay readable to their owner. */
  getArtifact(principal: Principal, id: string): KernelArtifactRecord {
    const row = this.db
      .prepare(
        "SELECT * FROM kernel_artifact WHERE id = ? AND (owner_id = ? OR (visibility = 'shared' AND archived_at IS NULL))",
      )
      .get(id, principal.userId) as Row | undefined | null;
    if (!row) throw kernelErrors.notFound("分析制品不存在或无权访问");
    return toArtifact(row);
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
