import { createHash } from "node:crypto";
import {
  parseUnit,
  ViewSpecSchema,
  type ViewSpec,
  type AnalysisUnit,
  type ClockSpec,
  type CrystalBoxPayload,
  type QueryComparison,
  type KernelDiagnostic,
  type ParamDef,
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
import { recordedViewer } from "./viewer_adapter.ts";
import { metricView } from "./views.ts";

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
  view_spec: ViewSpec;
  id: string;
  user_id: string;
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
  view_spec: ViewSpec;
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
}

type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v : undefined);

function auditScope(filter: AuditFilter): { where: string; args: string[] } {
  const predicates = ["created_at >= ?"];
  const args = [filter.since];
  for (const key of ["user_id", "action", "outcome"] as const) {
    const value = filter[key];
    if (value !== undefined) {
      predicates.push(`${key} = ?`);
      args.push(value);
    }
  }
  return { where: predicates.join(" AND "), args };
}

const auditEntry = (r: Row): AuditLogEntry => ({
  id: Number(r.id),
  user_id: String(r.user_id),
  action: String(r.action),
  ...(text(r.run_id) && { run_id: text(r.run_id) }),
  ...(text(r.unit_id) && { unit_id: text(r.unit_id), unit_version: text(r.unit_version) }),
  ...(text(r.publication_version) && { publication_version: text(r.publication_version) }),
  sensitivity_tags: JSON.parse(String(r.sensitivity_tags_json)) as string[],
  suppressed_cell_count: Number(r.suppressed_cell_count),
  censored_count: Number(r.censored_count),
  row_count: r.row_count === null || r.row_count === undefined ? null : Number(r.row_count),
  outcome: r.outcome === "error" ? "error" : "ok",
  error_code: text(r.error_code) ?? null,
  duration_ms: r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms),
  created_at: String(r.created_at),
});

/**
 * Rows written before every run executed a view carry no `view_spec_json`: their view is the one
 * metric they ran, shown whole. Its id derives from the row so repeated reads agree.
 */
const recordedViewId = (rowId: string) =>
  `view_${createHash("sha256").update(rowId).digest("hex").slice(0, 8)}`;
const storedView = (row: Row) =>
  row.view_spec_json ? ViewSpecSchema.parse(JSON.parse(String(row.view_spec_json))) : undefined;

function toArtifact(
  row: Row,
  unitParams: (id: string, version: string) => ParamDef[],
): KernelArtifactRecord {
  const id = String(row.id);
  const title = String(row.title);
  const logic_pin = JSON.parse(String(row.logic_pin_json)) as LogicPin;
  return {
    id,
    view_spec:
      storedView(row) ??
      metricView(
        recordedViewId(id),
        {
          id: logic_pin.unit_id,
          version: logic_pin.unit_version,
          title,
          params: unitParams(logic_pin.unit_id, logic_pin.unit_version),
        },
        logic_pin.params,
      ),
    owner_id: String(row.owner_id),
    title,
    ...(text(row.description) && { description: text(row.description) }),
    visibility: row.visibility === "shared" ? "shared" : "private",
    logic_pin,
    vintage_pin: JSON.parse(String(row.vintage_pin_json)) as VintagePin,
    clock_pin: JSON.parse(String(row.clock_pin_json)) as ClockPin,
    archived_at: text(row.archived_at) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export type StoredCard = Pick<
  KernelRunRecord,
  "id" | "unit" | "view_spec" | "clock" | "params" | "payload" | "viewer" | "governance"
>;
function viewerOf(row: Row): { viewer?: ViewerContext } {
  const viewer = row.viewer_json ? recordedViewer(String(row.viewer_json)) : undefined;
  return viewer ? { viewer } : {};
}
export function decodeCard(row: Row): StoredCard {
  const id = String(row.id);
  const unit = parseUnit(JSON.parse(String(row.unit_json)));
  const clock = JSON.parse(String(row.clock_json)) as ClockSpec;
  const params = JSON.parse(String(row.params_json)) as Record<string, unknown>;
  const view_spec = storedView(row) ?? metricView(recordedViewId(id), unit, params, clock);
  const payload = JSON.parse(String(row.payload_json)) as CrystalBoxPayload;
  return {
    id,
    view_spec,
    unit,
    clock,
    params,
    payload: { ...payload, view_spec: payload.view_spec ?? view_spec },
    ...viewerOf(row),
    ...(row.governance_json
      ? { governance: JSON.parse(String(row.governance_json)) as RunGovernanceSnapshot }
      : {}),
  };
}
/** Kernel persistence. Every statement is parameterized; employee-level records are never stored. */
export class KernelStore {
  private readonly db: SqliteDatabase;
  private readonly now: () => Date;
  private readonly packageUnits: () => readonly AnalysisUnit[];

  /** `packageUnits` are the units published outside `kernel_unit`, the semantic package's own. */
  constructor(
    db: SqliteDatabase,
    now: () => Date = () => new Date(),
    packageUnits: () => readonly AnalysisUnit[] = () => [],
  ) {
    this.db = db;
    this.now = now;
    this.packageUnits = packageUnits;
  }

  /** Parameters of a metric as registered, the pinned version first, for reading recorded pins. */
  private unitParams = (id: string, version: string): ParamDef[] => {
    const row = this.db
      .prepare(
        "SELECT unit_json FROM kernel_unit WHERE id = ? ORDER BY version = ? DESC, rowid DESC",
      )
      .get(id, version) as Row | undefined | null;
    if (row) return (JSON.parse(String(row.unit_json)) as Pick<AnalysisUnit, "params">).params;
    const units = this.packageUnits().filter((u) => u.id === id);
    return (units.find((u) => u.version === version) ?? units.at(-1))?.params ?? [];
  };

  private nextPurge = 0;
  purgeExpiredRuns() {
    const now = this.now();
    this.db.prepare("DELETE FROM kernel_run WHERE expires_at <= ?").run(now.toISOString());
    this.nextPurge = now.getTime() + 60_000;
  }
  insertRun(
    run: Omit<KernelRunRecord, "created_at" | "viewer" | "governance"> & {
      viewer: ViewerContext;
      governance: RunGovernanceSnapshot &
        Required<Pick<RunGovernanceSnapshot, "logic_digest" | "suppression">>;
    },
  ): void {
    if (this.now().getTime() >= this.nextPurge) this.purgeExpiredRuns();
    this.db
      .prepare(
        "INSERT INTO kernel_run(id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, viewer_json, governance_json, view_spec_json, created_at, expires_at) VALUES (?, ?, 'view', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        run.id,
        run.user_id,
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
        JSON.stringify(run.view_spec),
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
      ...decodeCard(row),
      user_id: String(row.user_id),
      trust_badge: row.trust_badge as TrustBadge,
      publication_version: String(row.publication_version),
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
        JSON.stringify(artifact.view_spec),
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
    return row ? toArtifact(row, this.unitParams) : undefined;
  }

  getArtifact(principal: Principal, id: string): KernelArtifactRecord {
    const artifact = this.findArtifact(principal, id);
    if (!artifact) throw kernelErrors.notFound("已存视图不存在或无权访问");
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
        JSON.stringify(update.view_spec),
        this.now().toISOString(),
        update.id,
        ownerId,
      );
  }

  /** Board links contain no saved payloads. A following pin points to the latest version. */
  metricBoards(principal: Principal, id: string, version: string, latest: boolean) {
    return this.db
      .prepare(`
      SELECT DISTINCT b.id, b.title
        FROM kernel_board b
        JOIN kernel_board_tile t ON t.board_id=b.id
        JOIN kernel_artifact a ON a.id=t.artifact_id
        JOIN json_each(coalesce(json_extract(a.logic_pin_json,'$.metrics'),json_array(json(a.logic_pin_json)))) m
       WHERE b.archived_at IS NULL AND a.archived_at IS NULL
         AND (b.visibility='shared' OR b.owner_id=?)
         AND (a.visibility='shared' OR a.owner_id=?)
         AND json_extract(m.value,'$.unit_id')=?
         AND CASE WHEN json_extract(a.logic_pin_json,'$.mode')='follow' THEN ?
                  ELSE coalesce(json_extract(m.value,'$.version'),json_extract(m.value,'$.unit_version'))=? END
       ORDER BY b.title,b.id`)
      .all(principal.userId, principal.userId, id, Number(latest), version) as {
      id: string;
      title: string;
    }[];
  }

  listArtifacts(principal: Principal, search?: string): KernelArtifactRecord[] {
    const pattern = `%${(search ?? "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return (
      this.db
        .prepare(
          "SELECT * FROM kernel_artifact WHERE archived_at IS NULL AND (owner_id = ? OR visibility = 'shared') AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id LIMIT 200",
        )
        .all(principal.userId, pattern) as Row[]
    ).map((row) => toArtifact(row, this.unitParams));
  }

  referencedByReport(id: string) {
    return !!this.db
      .prepare(`SELECT 1 FROM kernel_board_tile t JOIN kernel_board b ON b.id=t.board_id
        WHERE t.artifact_id=? AND b.preset='report' AND b.archived_at IS NULL LIMIT 1`)
      .get(id);
  }

  changeArtifact(
    principal: Principal,
    id: string,
    patch: { title: string; visibility: "shared" | "private" } | { restore: true },
  ) {
    const a = this.getArtifact(principal, id);
    if (a.owner_id !== principal.userId) throw kernelErrors.forbidden("仅视图所有者可修改");
    const at = this.now().toISOString();
    if (!("restore" in patch) && a.archived_at) throw kernelErrors.conflict("请先恢复已归档的视图");
    if ("restore" in patch)
      this.db
        .prepare(
          "UPDATE kernel_artifact SET archived_at=NULL,updated_at=? WHERE id=? AND owner_id=?",
        )
        .run(at, id, principal.userId);
    else {
      const view = JSON.stringify({
        ...a.view_spec,
        title: patch.title,
        space: patch.visibility === "shared" ? "shared" : "personal",
      });
      this.db
        .prepare(
          "UPDATE kernel_artifact SET title=?,visibility=?,view_spec_json=?,updated_at=? WHERE id=? AND owner_id=? AND archived_at IS NULL",
        )
        .run(patch.title, patch.visibility, view, at, id, principal.userId);
    }
    return this.getArtifact(principal, id);
  }
  archiveArtifact(principal: Principal, id: string): KernelArtifactRecord {
    const artifact = this.getArtifact(principal, id);
    if (artifact.owner_id !== principal.userId)
      throw kernelErrors.forbidden("只有视图所有者可以归档该视图");
    const at = this.now().toISOString();
    this.db
      .prepare(
        "UPDATE kernel_artifact SET archived_at = COALESCE(archived_at, ?), updated_at = ? WHERE id = ? AND owner_id = ?",
      )
      .run(at, at, id, principal.userId);
    return this.getArtifact(principal, id);
  }

  /** Audit aggregates over `[since, now]`, newest entries first; rows carry identifiers only. */
  auditOverview(filter: AuditFilter & { limit: number; offset: number }): KernelAuditOverview {
    const { where, args } = auditScope(filter);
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
    ).map(auditEntry);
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

  /** The newest `limit` entries of an audit scope and how many entries it holds in all. */
  auditEntries(filter: AuditFilter, limit: number): { entries: AuditLogEntry[]; total: number } {
    const { where, args } = auditScope(filter);
    const rows = this.db
      .prepare(
        `SELECT *, count(*) OVER () AS scope_total FROM kernel_audit_log WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .all(...args, limit) as Row[];
    return { entries: rows.map(auditEntry), total: Number(rows[0]?.scope_total ?? 0) };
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
