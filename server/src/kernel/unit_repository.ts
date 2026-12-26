import { randomBytes } from "node:crypto";
import {
  type AnalysisUnit,
  compareUnitVersions,
  isLocalMetricRef,
  isLocalUnitId,
  KernelError,
  LOCAL_UNIT_ID_PREFIX,
  UnitRegistry,
} from "@pa/kernel";
import type { Principal } from "../platform/principal.ts";
import type { CertificationRecordView } from "../protocol/workspace.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import type { UnitOfWork } from "../storage/unit_of_work.ts";
import { kernelErrors } from "./errors.ts";
import type { EvidenceGovernance, KernelArtifactRecord, QuarantinedUnit } from "./records.ts";

/** The version a personal metric is named at. */
export const FIRST_VERSION = "1";

type Row = Record<string, unknown>;
const exists = (row: unknown) => row != null;
function canReadSpace(principal: Principal, space: AnalysisUnit["space"], owner: string): boolean {
  return space === "certified" || owner === principal.userId;
}

interface ResolverSnapshot {
  registry: UnitRegistry;
  quarantined: QuarantinedUnit[];
  archivedPersonal: ReadonlySet<string>;
}

/** Stored metric versions and the resolvers read from them; versions are immutable once registered. */
export class UnitRepository {
  private cache = new WeakMap<readonly AnalysisUnit[], Map<string, ResolverSnapshot>>();
  private stamp = "";
  private readonly db: SqliteDatabase;
  private readonly now: () => Date;
  private readonly work: UnitOfWork;
  constructor(db: SqliteDatabase, now: () => Date, work: UnitOfWork) {
    this.db = db;
    this.now = now;
    this.work = work;
    work.onRollback(() => this.invalidate());
  }

  private invalidate(): void {
    this.cache = new WeakMap();
  }

  /**
   * Loads the principal's unit registry while isolating invalid database rows (such as certified
   * units with unpinned calls) so database upgrades never break discovery.
   */
  loadResolver(principal: Principal, baseUnits: readonly AnalysisUnit[]): ResolverSnapshot {
    // `data_version` moves when another connection commits; the row fingerprint covers appends
    // and archives made through this one.
    const stamp = JSON.stringify([
      this.db.prepare("PRAGMA data_version").get(),
      this.db
        .prepare(
          "SELECT coalesce(max(rowid),0) AS latest, count(*) AS total, count(archived_at) AS archived FROM kernel_unit",
        )
        .get(),
    ]);
    if (this.stamp !== stamp) {
      this.invalidate();
      this.stamp = stamp;
    }
    const key = principal.userId;
    let entries = this.cache.get(baseUnits);
    if (!entries) {
      entries = new Map();
      this.cache.set(baseUnits, entries);
    }
    const hit = entries.get(key);
    if (hit) return hit;
    const registry = new UnitRegistry();
    const quarantined: QuarantinedUnit[] = [];
    for (const unit of baseUnits) registry.register(unit);
    const rows = this.db
      .prepare(
        "SELECT id, version, title, space, owner_id, unit_json, archived_at FROM kernel_unit WHERE space = 'certified' OR owner_id = ? ORDER BY created_at, rowid",
      )
      .all(principal.userId) as Row[];
    const live = new Set<string>();
    const archivedPersonal = new Set<string>();
    for (const row of rows) {
      const space = row.space as AnalysisUnit["space"];
      if (!canReadSpace(principal, space, String(row.owner_id))) continue;
      if (space === "personal") (row.archived_at ? archivedPersonal : live).add(String(row.id));
      try {
        registry.register(JSON.parse(String(row.unit_json)));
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
    for (const id of live) archivedPersonal.delete(id);
    const result = { registry, quarantined, archivedPersonal };
    if (entries.size >= 128) entries.delete(entries.keys().next().value!);
    entries.set(key, result);
    return result;
  }

  /**
   * Resolver over the units the principal may read: certified units (package then database)
   * and only the principal's own personal units.
   */
  resolverFor(principal: Principal, baseUnits: readonly AnalysisUnit[]): UnitRegistry {
    return this.loadResolver(principal, baseUnits).registry;
  }

  /**
   * Resolver scoped to a single authorized artifact: overlays the artifact's own `local_units` and
   * for another owner's shared view loads only the exact `(unit_id, version)` personal closure
   * referenced by the view (respecting `logic_pin`) and its `local_units`, without leaking other
   * versions, unrelated dependencies or other users' personal units.
   */
  resolverForArtifact(
    principal: Principal,
    artifact: Pick<
      KernelArtifactRecord,
      "owner_id" | "visibility" | "view_spec" | "local_units" | "logic_pin"
    >,
    baseUnits: readonly AnalysisUnit[],
  ): UnitRegistry {
    const base = this.resolverFor(principal, baseUnits);
    const localUnits = artifact.local_units ?? [];
    if (artifact.visibility !== "shared" || artifact.owner_id === principal.userId) {
      return localUnits.length ? base.overlay(localUnits) : base;
    }
    const registry = base.clone();
    const byExact = this.db.prepare(
      "SELECT unit_json FROM kernel_unit WHERE id = ? AND version = ? AND owner_id = ? AND space = 'personal' LIMIT 1",
    );
    const byId = this.db.prepare(
      "SELECT unit_json FROM kernel_unit WHERE id = ? AND owner_id = ? AND space = 'personal' ORDER BY created_at, rowid",
    );
    const pending: { unit_id: string; version?: string }[] = [];
    for (const [i, m] of artifact.view_spec.metrics.entries()) {
      if (isLocalMetricRef(m)) continue;
      const pinned =
        artifact.logic_pin.metrics[i]?.unit_id === m.unit_id
          ? artifact.logic_pin.metrics[i]!.version
          : artifact.logic_pin.metrics.find((p) => p.unit_id === m.unit_id)?.version;
      if (artifact.logic_pin.mode === "pinned" || m.version !== undefined) {
        const version = m.version ?? pinned;
        if (version !== undefined) pending.push({ unit_id: m.unit_id, version });
      } else {
        pending.push({ unit_id: m.unit_id });
      }
    }
    for (const unit of localUnits) {
      for (const node of unit.nodes) {
        if (node.op === "call")
          pending.push({
            unit_id: node.unit_id,
            ...(node.version !== undefined && { version: node.version }),
          });
      }
    }
    const visited = new Set<string>();
    const loaded = new Set<string>();
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const visitKey = `${next.unit_id}@${next.version ?? "*"}`;
      if (visited.has(visitKey)) continue;
      visited.add(visitKey);
      if (base.resolve(next.unit_id, next.version)) continue;
      let target: AnalysisUnit | undefined;
      if (next.version !== undefined) {
        const row = byExact.get(next.unit_id, next.version, artifact.owner_id) as
          | Row
          | undefined
          | null;
        if (row) {
          try {
            target = JSON.parse(String(row.unit_json)) as AnalysisUnit;
          } catch {
            target = undefined;
          }
        }
      } else {
        const candidates: AnalysisUnit[] = [];
        for (const row of byId.all(next.unit_id, artifact.owner_id) as Row[]) {
          try {
            candidates.push(JSON.parse(String(row.unit_json)) as AnalysisUnit);
          } catch {
            // Skip malformed rows while locating the latest valid personal version.
          }
        }
        target = candidates.sort(compareUnitVersions).at(-1);
      }
      if (!target) continue;
      const loadedKey = `${target.id}@${target.version}`;
      if (loaded.has(loadedKey) || registry.resolve(target.id, target.version)) continue;
      try {
        const unit = registry.register(target);
        loaded.add(loadedKey);
        for (const node of unit.nodes) {
          if (node.op === "call")
            pending.push({
              unit_id: node.unit_id,
              ...(node.version !== undefined && { version: node.version }),
            });
        }
      } catch (error) {
        if (!(error instanceof KernelError)) throw error;
      }
    }
    return localUnits.length ? registry.overlay(localUnits) : registry;
  }

  certifiedUnitCount(): number {
    const row = this.db
      .prepare("SELECT count(*) AS n FROM kernel_unit WHERE space = 'certified'")
      .get() as Row;
    return Number(row.n);
  }

  /** The version a revision of the owner's metric `id` takes; undefined when they have none by it. */
  nextVersion(owner: string, id: string): string | undefined {
    const own = this.db
      .prepare("SELECT version FROM kernel_unit WHERE owner_id=? AND id=? AND space='personal'")
      .all(owner, id) as Row[];
    if (!own.length) return undefined;
    const highest = own.reduce((max, row) => {
      const value = String(row.version);
      return /^\d+$/.test(value) && BigInt(value) > max ? BigInt(value) : max;
    }, 0n);
    return String(highest + 1n);
  }

  /** An id no unit has, for a new personal metric; it starts with `hint` when there is one. */
  newPersonalId(baseUnits: readonly AnalysisUnit[], hint?: string): string {
    if (hint !== undefined && (isLocalUnitId(hint) || isLocalUnitId(`${hint}_`))) {
      throw kernelErrors.validation(
        `${LOCAL_UNIT_ID_PREFIX} 前缀为系统保留的临时局部指标标识，请使用业务指标标识`,
      );
    }
    const used = this.db.prepare("SELECT 1 FROM kernel_unit WHERE id=? LIMIT 1");
    let id: string;
    do {
      id = hint
        ? `${hint}_${randomBytes(3).toString("hex")}`
        : `m_${randomBytes(4).toString("hex")}`;
    } while (isLocalUnitId(id) || baseUnits.some((u) => u.id === id) || exists(used.get(id)));
    return id;
  }

  /** Registers an immutable unit version; a unit id keeps the space of its first version. */
  registerUnit(ownerId: string, unit: AnalysisUnit, baseUnits: readonly AnalysisUnit[]): void {
    this.work.atomic(() => this.insertUnit(ownerId, unit, baseUnits));
    this.invalidate();
  }

  /** Registers an official version together with the evidence and governance it was certified under. */
  registerCertified(
    certifiedBy: string,
    unit: AnalysisUnit,
    baseUnits: readonly AnalysisUnit[],
    record: Pick<
      CertificationRecordView,
      "logic_digest" | "publication_version" | "org_scope" | "evidence"
    > & { evidence_governance: readonly EvidenceGovernance[] },
  ): void {
    this.work.atomic(() => {
      this.insertUnit(certifiedBy, unit, baseUnits);
      this.db
        .prepare(
          "INSERT INTO kernel_certification(unit_id, unit_version, logic_digest, certified_by, certified_at, publication_version, org_scope_json, evidence_json, evidence_governance_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          unit.id,
          unit.version,
          record.logic_digest,
          certifiedBy,
          this.now().toISOString(),
          record.publication_version,
          JSON.stringify(record.org_scope),
          JSON.stringify(record.evidence),
          JSON.stringify(record.evidence_governance),
        );
    });
    this.invalidate();
  }

  certificationOf(
    id: string,
    version: string,
  ): { record: CertificationRecordView; governance?: EvidenceGovernance[] } | undefined {
    const row = this.db
      .prepare("SELECT * FROM kernel_certification WHERE unit_id = ? AND unit_version = ?")
      .get(id, version) as Row | undefined | null;
    if (!row) return undefined;
    const record: CertificationRecordView = {
      unit_id: String(row.unit_id),
      unit_version: String(row.unit_version),
      logic_digest: String(row.logic_digest),
      certified_by: String(row.certified_by),
      certified_at: String(row.certified_at),
      publication_version: String(row.publication_version),
      org_scope: JSON.parse(String(row.org_scope_json)),
      evidence: JSON.parse(String(row.evidence_json)),
    };
    const governance =
      typeof row.evidence_governance_json === "string"
        ? (JSON.parse(row.evidence_governance_json) as EvidenceGovernance[])
        : undefined;
    return { record, ...(governance && { governance }) };
  }

  /** How many figures the certifications on record rest on. */
  certifiedFigureCount(): number {
    const row = this.db
      .prepare(
        "SELECT coalesce(sum(json_array_length(evidence_json)), 0) AS n FROM kernel_certification",
      )
      .get() as Row;
    return Number(row.n);
  }

  /** Whether an official version was certified in the console, not released with the package. */
  isCertified(id: string, version: string): boolean {
    return exists(
      this.db
        .prepare("SELECT 1 FROM kernel_unit WHERE id = ? AND version = ? AND space = 'certified'")
        .get(id, version),
    );
  }

  /** Refuses reserved prefixes, an id that belongs to another space, and a version already on record. */
  requireFree(unit: AnalysisUnit, baseUnits: readonly AnalysisUnit[]): void {
    if (isLocalUnitId(unit.id))
      throw kernelErrors.validation(
        `单元 ID「${unit.id}」使用了系统保留前缀「${LOCAL_UNIT_ID_PREFIX}」，请使用业务指标标识`,
      );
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
        `单元「${unit.id}」的版本 ${unit.version} 已存在，已登记版本不可变，请换一个更大的版本号`,
      );
  }

  private insertUnit(
    ownerId: string,
    unit: AnalysisUnit,
    baseUnits: readonly AnalysisUnit[],
  ): void {
    if (isLocalUnitId(unit.id))
      throw kernelErrors.validation(
        `单元 ID「${unit.id}」使用了系统保留前缀「${LOCAL_UNIT_ID_PREFIX}」，不能持久化`,
      );
    this.requireFree(unit, baseUnits);
    this.db
      .prepare(
        "INSERT INTO kernel_unit(id, version, space, status, owner_id, title, description, parent_id, parent_version, unit_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
        this.now().toISOString(),
      );
  }

  /** Retires every live version of the owner's personal metric; false when there is none. */
  archivePersonal(ownerId: string, id: string): boolean {
    const row = this.db
      .prepare(
        "UPDATE kernel_unit SET archived_at=? WHERE id=? AND owner_id=? AND space='personal' AND archived_at IS NULL RETURNING id",
      )
      .get(this.now().toISOString(), id, ownerId);
    this.invalidate();
    return exists(row);
  }
}
