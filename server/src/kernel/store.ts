import { createHash, randomUUID } from "node:crypto";
import {
  type AnalysisUnit,
  ATTRIBUTION_ID_PREFIX,
  type AttributionFindings,
  AttributionFindingsSchema,
  diagnostic,
  KernelError,
  isAttributionId,
  parseUnit,
  TrustBadgeSchema,
  ViewPresentationSchema,
  ViewSpecSchema,
  type ClockSpec,
  type ViewPresentation,
} from "@pa/kernel";
import { canonical, normalizePresentation } from "@pa/kernel/protocol";
import { z } from "zod";
import { recordedRunViewer } from "../platform/access.ts";
import type { AuditChannel, AuditSource } from "../platform/audit.ts";
import type { Principal } from "../platform/principal.ts";
import type { ClockPin, VintagePin } from "../protocol/artifacts.ts";
import type {
  AuditCounts,
  AuditFriction,
  AuditLogEntry,
  AuditRequest,
  KernelAuditOverview,
} from "../protocol/audit.ts";
import { type SqliteDatabase, transaction } from "../storage/sqlite.ts";
import { kernelErrors } from "./errors.ts";
import type {
  AttributionMember,
  AttributionRecord,
  KernelArtifactRecord,
  KernelRunRecord,
  RunGovernanceSnapshot,
  RunValues,
  StoredComparison,
} from "./records.ts";

/**
 * Part of every run's identity and of every stored row: raise it when `RunValues` changes. A row
 * another format wrote is not a run this build can read.
 */
export const RUN_FORMAT_VERSION = 8;

/** A run as it executed, before it is stored under `content_key`. */
type NewRun = Omit<KernelRunRecord, "run_id" | "comparison_id" | "comparison" | "created_at"> & {
  content_key: string;
};

export interface KernelAuditEntry {
  user_id: string;
  action: string;
  channel?: AuditChannel;
  source?: AuditSource;
  proposal_id?: string;
  /** The board or view an action changed. */
  target_id?: string;
  run_id?: string;
  unit_id?: string;
  unit_version?: string;
  publication_version?: string;
  accessed_sources?: string[];
  suppressed_cell_count?: number;
  has_censored_samples?: boolean;
  row_count?: number;
  outcome: "ok" | "error";
  error_code?: string;
  duration_ms?: number;
  /** What the action asked the kernel for; kept with the entry, which outlives every run. */
  request?: AuditRequest;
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

/** An entry that failed. One its user called off is recorded as an error but is not a failure. */
const FAILED = "outcome = 'error' AND error_code IS NOT 'ABORTED'";

function auditScope(filter: AuditFilter): { where: string; args: string[] } {
  const predicates = ["created_at >= ?"];
  const args = [filter.since];
  for (const key of ["user_id", "action"] as const) {
    const value = filter[key];
    if (value !== undefined) {
      predicates.push(`${key} = ?`);
      args.push(value);
    }
  }
  if (filter.outcome) predicates.push(filter.outcome === "ok" ? "outcome = 'ok'" : FAILED);
  return { where: predicates.join(" AND "), args };
}

const FRICTION_GROUPS = 50;
/** What a failed entry named: a metric that never resolved, else its unit, view or board; free text yields nothing. */
const FRICTION_TARGET = `(
  SELECT CASE WHEN id GLOB '*[^A-Za-z0-9_-]*' THEN NULL ELSE id END FROM (SELECT coalesce(
    (SELECT json_extract(m.value, '$.unit_id') FROM json_each(request_json, '$.view.metrics') m
     WHERE json_extract(m.value, '$.version') IS NULL LIMIT 1),
    unit_id, target_id) AS id))`;

const auditEntry = (r: Row): AuditLogEntry => ({
  id: Number(r.id),
  user_id: String(r.user_id),
  action: String(r.action),
  ...(text(r.channel) && { channel: text(r.channel) as AuditChannel }),
  ...(text(r.source) && { source: text(r.source) as AuditSource }),
  ...(text(r.proposal_id) && { proposal_id: text(r.proposal_id) }),
  ...(text(r.target_id) && { target_id: text(r.target_id) }),
  ...(text(r.run_id) && { run_id: text(r.run_id) }),
  ...(text(r.unit_id) && { unit_id: text(r.unit_id), unit_version: text(r.unit_version) }),
  ...(text(r.publication_version) && { publication_version: text(r.publication_version) }),
  accessed_sources:
    r.accessed_sources_json === null || r.accessed_sources_json === undefined
      ? null
      : (JSON.parse(String(r.accessed_sources_json)) as string[]),
  suppressed_cell_count: Number(r.suppressed_cell_count),
  ...(Number(r.censored_count) > 0 && { has_censored_samples: true }),
  row_count: r.row_count === null || r.row_count === undefined ? null : Number(r.row_count),
  outcome: r.outcome === "error" ? "error" : "ok",
  error_code: text(r.error_code) ?? null,
  duration_ms: r.duration_ms === null || r.duration_ms === undefined ? null : Number(r.duration_ms),
  ...(text(r.request_json) && { request: JSON.parse(String(r.request_json)) as AuditRequest }),
  created_at: String(r.created_at),
});

/** A stored JSON column in the one shape this build writes; any other is corrupt, never repaired. */
function stored<T>(schema: z.ZodType<T>, json: unknown, what: string): T {
  const parsed = schema.safeParse(JSON.parse(String(json)));
  if (!parsed.success) throw new Error(`Stored ${what} is malformed`);
  return parsed.data;
}

const LogicPinSchema: z.ZodType<KernelArtifactRecord["logic_pin"]> = z.strictObject({
  mode: z.enum(["follow", "pinned"]),
  metrics: z
    .array(
      z.strictObject({
        unit_id: z.string().min(1),
        version: z.string().min(1),
        status: TrustBadgeSchema,
        title: z.string().optional(),
      }),
    )
    .min(1),
  params: z.record(z.string(), z.unknown()),
  logic_digest: z.string().min(1),
});

const GovernanceSchema: z.ZodType<RunGovernanceSnapshot> = z.strictObject({
  artifact_id: z.string().min(1).optional(),
  source_view_id: z.string().min(1).optional(),
  internal_attribution: z.literal(true).optional(),
  logic_digest: z.string().min(1),
  suppression: z.strictObject({
    source_k: z.record(z.string(), z.number()),
    gates: z.array(
      z.strictObject({
        node_id: z.string(),
        k: z.number(),
        having_min_support: z.boolean(),
        masked_columns: z.array(z.string()),
      }),
    ),
  }),
});

/** The parts of `RunValues` and no other; what each holds was checked on write. */
const ValuesShape = z
  .strictObject({
    columns: z.array(z.unknown()),
    rows: z.array(z.unknown()),
    overall_row: z.looseObject({}).optional(),
    meta: z.looseObject({}),
    run_facts: z.looseObject({}),
    effective_watermarks: z.record(z.string(), z.string()),
    drillable_dimensions: z.array(z.string()).optional(),
  } satisfies Record<keyof RunValues | "drillable_dimensions", z.ZodType>)
  .transform(({ drillable_dimensions: _legacy, ...values }) => values);
const ATTRIBUTION_FORMAT_VERSION = 2;
const FindingsShape = z.strictObject({
  format_version: z.literal(ATTRIBUTION_FORMAT_VERSION),
  findings: AttributionFindingsSchema,
});

/** Decodes stored run-local unit definitions; returns undefined when absent or empty. */
function decodeLocalUnits(json: unknown, what: string): AnalysisUnit[] | undefined {
  const raw = text(json);
  if (!raw) return undefined;
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`Stored ${what} is malformed`);
  if (!parsed.length) return undefined;
  return parsed.map((item) => parseUnit(item));
}

function toArtifact(row: Row): KernelArtifactRecord {
  const id = String(row.id);
  // A saved name or description can differ from the source view's wording.
  const view = stored(ViewSpecSchema, row.view_spec_json, `view of artifact ${id}`);
  const title = String(row.title);
  const description = text(row.description) ?? view.description;
  const local_units = decodeLocalUnits(row.local_units_json, `local units of artifact ${id}`);
  return {
    id,
    view_spec: { ...view, title, ...(description !== undefined && { description }) },
    ...(local_units && { local_units }),
    owner_id: String(row.owner_id),
    title,
    ...(description && { description }),
    visibility: row.visibility === "shared" ? "shared" : "private",
    logic_pin: stored(LogicPinSchema, row.logic_pin_json, `logic pin of artifact ${id}`),
    vintage_pin: JSON.parse(String(row.vintage_pin_json)) as VintagePin,
    clock_pin: JSON.parse(String(row.clock_pin_json)) as ClockPin,
    archived_at: text(row.archived_at) ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

/** The run a row stores, or nothing when another format wrote it. */
function decodeRun(row: Row): KernelRunRecord | undefined {
  if (Number(row.format_version) !== RUN_FORMAT_VERSION) return undefined;
  const id = String(row.id);
  const viewer = recordedRunViewer(String(row.viewer_json));
  if (!viewer) throw new Error(`Stored run ${id} is malformed`);
  const local_units = decodeLocalUnits(row.local_units_json, `local units of run ${id}`);
  return {
    id,
    run_id: id,
    view_spec: stored(ViewSpecSchema, row.view_spec_json, `view of run ${id}`),
    user_id: String(row.user_id),
    unit: parseUnit(JSON.parse(String(row.unit_json))),
    ...(local_units && { local_units }),
    clock: JSON.parse(String(row.clock_json)) as ClockSpec,
    params: JSON.parse(String(row.params_json)) as Record<string, unknown>,
    publication_version: String(row.publication_version),
    values: stored(ValuesShape, row.values_json, `values of run ${id}`) as unknown as RunValues,
    viewer,
    governance: stored(GovernanceSchema, row.governance_json, `governance of run ${id}`),
    created_at: String(row.created_at),
    expires_at: String(row.expires_at),
  };
}

// An attribution lives as long as the card it explains is leased, or a conversation turn cites it.
const LIVE_ATTRIBUTION = `(EXISTS (SELECT 1 FROM kernel_agent_turn_run t WHERE t.attribution_id = a.id)
  OR EXISTS (SELECT 1 FROM kernel_run b WHERE b.id = a.base_run_id AND b.expires_at > ?))`;
// Conversation turns keep the runs they reference past their TTL, and attributions the runs they read.
const RETAINED = `(expires_at > ? OR EXISTS (SELECT 1 FROM kernel_agent_turn_run t WHERE t.run_id = kernel_run.id)
  OR EXISTS (SELECT 1 FROM kernel_attribution_run m JOIN kernel_attribution a ON a.id = m.attribution_id
    WHERE m.run_id = kernel_run.id AND ${LIVE_ATTRIBUTION}))`;

/** Kernel persistence. Every statement is parameterized; employee-level records are never stored. */
export class KernelStore {
  private readonly db: SqliteDatabase;
  private readonly now: () => Date;

  constructor(db: SqliteDatabase, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  private nextPurge = 0;
  /** Deletes expired runs nothing retains, with their comparisons and the attributions of them. */
  purgeExpiredRuns() {
    const now = this.now();
    const at = now.toISOString();
    this.db.prepare(`DELETE FROM kernel_attribution AS a WHERE NOT ${LIVE_ATTRIBUTION}`).run(at);
    this.db.prepare(`DELETE FROM kernel_run WHERE NOT ${RETAINED}`).run(at, at);
    this.nextPurge = now.getTime() + 60_000;
  }

  /** Stores a run under its content key; false when an equal run of the same user already holds it. */
  insertRun(run: NewRun): boolean {
    if (this.now().getTime() >= this.nextPurge) this.purgeExpiredRuns();
    const inserted = this.db
      .prepare(
        "INSERT INTO kernel_run(id, user_id, format_version, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, values_json, viewer_json, governance_json, view_spec_json, local_units_json, content_key, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, content_key) WHERE content_key IS NOT NULL DO NOTHING RETURNING id",
      )
      .get(
        run.id,
        run.user_id,
        RUN_FORMAT_VERSION,
        run.unit.id,
        run.unit.version,
        run.publication_version,
        JSON.stringify(run.unit),
        JSON.stringify(run.clock),
        JSON.stringify(run.params),
        JSON.stringify(run.values),
        JSON.stringify(run.viewer),
        JSON.stringify(run.governance),
        JSON.stringify(run.view_spec),
        run.local_units?.length ? JSON.stringify(run.local_units) : null,
        run.content_key,
        this.now().toISOString(),
        run.expires_at,
      );
    return inserted != null;
  }

  /** Rows of the user's run stored under `contentKey`; its lease is left alone. */
  storedRowCount(userId: string, contentKey: string): number | undefined {
    const row = this.db
      .prepare(
        "SELECT json_array_length(values_json, '$.rows') AS n FROM kernel_run WHERE user_id = ? AND content_key = ?",
      )
      .get(userId, contentKey) as Row | undefined | null;
    return row ? Number(row.n) : undefined;
  }

  /** The user's run stored under `contentKey`, its lease extended to `expiresAt`. */
  leaseRun(userId: string, contentKey: string, expiresAt: string): KernelRunRecord | undefined {
    const row = this.db
      .prepare(
        "UPDATE kernel_run SET expires_at = max(expires_at, ?) WHERE user_id = ? AND content_key = ? RETURNING *",
      )
      .get(expiresAt, userId, contentKey) as Row | undefined | null;
    return row ? decodeRun(row) : undefined;
  }

  /** Extends the lease of a card's underlying run(s) so purging them does not take the card along. */
  leaseRunById(userId: string, cardId: string, expiresAt: string): void {
    this.db
      .prepare(
        `UPDATE kernel_run SET expires_at = max(expires_at, ?)
         WHERE user_id = ? AND id IN (
           SELECT ?
           UNION
           SELECT base_run_id FROM kernel_run_comparison WHERE id = ?
           UNION
           SELECT reference_run_id FROM kernel_run_comparison WHERE id = ?
           UNION
           SELECT base_run_id FROM kernel_run_presentation WHERE id = ?
           UNION
           SELECT c.reference_run_id FROM kernel_run_presentation p
           JOIN kernel_run_comparison c ON c.id = p.comparison_id
           WHERE p.id = ?
         )`,
      )
      .run(expiresAt, userId, cardId, cardId, cardId, cardId, cardId);
  }

  /** Records the comparison of two of the user's runs and returns its card id; equal ones share it. */
  recordComparison(baseRunId: string, comparison: StoredComparison): string {
    const { kind, reference_run_id, slice, point_pairs, compare_to } = comparison;
    const json = canonical({
      kind,
      reference_run_id,
      ...(compare_to ? { compare_to } : slice ? { slice } : {}),
      ...(point_pairs && { point_pairs }),
    });
    const row = this.db
      .prepare(
        "INSERT INTO kernel_run_comparison(id, base_run_id, reference_run_id, content_key, comparison_json, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(base_run_id, reference_run_id, content_key) WHERE content_key IS NOT NULL DO UPDATE SET id = id RETURNING id",
      )
      .get(
        randomUUID(),
        baseRunId,
        comparison.reference_run_id,
        createHash("sha256").update(json).digest("hex"),
        json,
        this.now().toISOString(),
      ) as Row;
    return String(row.id);
  }

  /**
   * Records an immutable presentation over a run or comparison and returns its card id.
   * An empty/auto presentation is stored as `{"default_view":"auto"}` to explicitly clear any
   * legacy presentation embedded on the underlying `kernel_run`.
   */
  recordPresentation(
    baseRunId: string,
    presentation: ViewPresentation,
    comparisonId?: string,
  ): string {
    const storedPresentation: ViewPresentation = normalizePresentation(presentation) ?? {
      default_view: "auto",
    };
    const json = canonical(storedPresentation);
    const row = this.db
      .prepare(
        "INSERT INTO kernel_run_presentation(id, base_run_id, comparison_id, presentation_json, content_key, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(base_run_id, coalesce(comparison_id, ''), content_key) DO UPDATE SET id = id RETURNING id",
      )
      .get(
        randomUUID(),
        baseRunId,
        comparisonId ?? null,
        json,
        createHash("sha256").update(json).digest("hex"),
        this.now().toISOString(),
      ) as Row;
    return String(row.id);
  }

  /** Returns the caller's own retained card; anything else is indistinguishable from missing. */
  getRun(principal: Principal, cardId: string): KernelRunRecord {
    const run = this.findRun(principal, cardId);
    if (!run)
      throw kernelErrors.notFound(
        "分析结果不存在或已过期，请重新运行分析",
        "该 run_id 不存在或已过期，请用 query 重新查询后再继续。",
      );
    return run;
  }
  findRun(principal: Principal, cardId: string): KernelRunRecord | undefined {
    const run = this.retainedRun(principal, cardId);
    if (run?.governance.internal_attribution)
      throw new KernelError([
        diagnostic(
          "LIFECYCLE_INVALID",
          "",
          "归因内部辅助运行不能作为用户卡片使用",
          "请使用原始查询卡片的 run_id",
        ),
      ]);
    return run;
  }

  /** Only attribution evidence and re-admission can read internal runs. */
  getAttributionRun(principal: Principal, runId: string): KernelRunRecord {
    const run = this.retainedRun(principal, runId);
    if (!run)
      throw kernelErrors.notFound(
        "分析结果不存在或已过期，请重新运行分析",
        "该 run_id 不存在或已过期，请用 query 重新查询后再继续。",
      );
    return run;
  }

  private retainedRun(principal: Principal, cardId: string): KernelRunRecord | undefined {
    if (isAttributionId(cardId))
      throw kernelErrors.validation(
        "该句柄是归因结果而非卡片，请改用它的 base_run_id",
        undefined,
        "请改用该归因结果返回中的 base_run_id 调用 query、save_view 或 create_export 等工具。",
      );
    const now = this.now().toISOString();
    const own = this.db.prepare(
      `SELECT * FROM kernel_run WHERE id = ? AND user_id = ? AND ${RETAINED}`,
    );
    const held = (id: string) => own.get(id, principal.userId, now, now) as Row | undefined | null;
    const row = held(cardId);
    if (row) return decodeRun(row);
    const compared = this.db
      .prepare("SELECT * FROM kernel_run_comparison WHERE id = ?")
      .get(cardId) as Row | undefined | null;
    if (compared) {
      const base = held(String(compared.base_run_id));
      if (!base || !held(String(compared.reference_run_id))) return;
      const run = decodeRun(base);
      if (!run) return;
      const comparison = JSON.parse(String(compared.comparison_json)) as StoredComparison;
      return {
        ...run,
        id: cardId,
        comparison_id: cardId,
        comparison,
        view_spec: comparison.compare_to
          ? { ...run.view_spec, compare_to: comparison.compare_to }
          : run.view_spec,
      };
    }
    const presented = this.db
      .prepare("SELECT * FROM kernel_run_presentation WHERE id = ?")
      .get(cardId) as Row | undefined | null;
    if (!presented) return;
    const base = held(String(presented.base_run_id));
    if (!base) return;
    const run = decodeRun(base);
    if (!run) return;
    const presentation = stored(
      ViewPresentationSchema,
      presented.presentation_json,
      `presentation of run ${cardId}`,
    );
    const normalizedPresentation = normalizePresentation(presentation);
    let view_spec = run.view_spec;
    if (normalizedPresentation) {
      view_spec = { ...run.view_spec, presentation: normalizedPresentation };
    } else if (run.view_spec.presentation !== undefined) {
      const { presentation: _, ...rest } = run.view_spec;
      view_spec = rest;
    }
    const comparisonId = text(presented.comparison_id);
    if (!comparisonId) {
      return {
        ...run,
        id: cardId,
        view_spec,
      };
    }
    const linked = this.db
      .prepare("SELECT * FROM kernel_run_comparison WHERE id = ?")
      .get(comparisonId) as Row | undefined | null;
    if (
      !linked ||
      String(linked.base_run_id) !== run.run_id ||
      !held(String(linked.reference_run_id))
    )
      return;
    const comparison = JSON.parse(String(linked.comparison_json)) as StoredComparison;
    return {
      ...run,
      id: cardId,
      comparison_id: comparisonId,
      comparison,
      view_spec: comparison.compare_to
        ? { ...view_spec, compare_to: comparison.compare_to }
        : view_spec,
    };
  }

  /**
   * Stores the attribution of `card` with every run it read and returns its handle; an equal one
   * of the same user is shared.
   */
  recordAttribution(
    card: KernelRunRecord,
    findings: AttributionFindings,
    members: readonly AttributionMember[],
  ): string {
    const json = canonical({ format_version: ATTRIBUTION_FORMAT_VERSION, findings });
    const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const unique = new Map(members.map((m) => [JSON.stringify([m.dimension, m.run_id]), m]));
    const ordered = [...unique.values()].sort(
      (a, b) => compare(a.dimension ?? "", b.dimension ?? "") || compare(a.run_id, b.run_id),
    );
    return transaction(this.db, () => {
      const row = this.db
        .prepare(
          "INSERT INTO kernel_attribution(id, user_id, base_run_id, comparison_id, measure_key, attribution_json, content_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, content_key) DO UPDATE SET id = id RETURNING id",
        )
        .get(
          `${ATTRIBUTION_ID_PREFIX}${randomUUID()}`,
          card.user_id,
          card.run_id,
          card.comparison_id ?? (card.comparison ? card.id : null),
          findings.measure.key,
          json,
          createHash("sha256")
            .update(canonical([json, ordered]))
            .digest("hex"),
          this.now().toISOString(),
        ) as Row;
      const id = String(row.id);
      const member = this.db.prepare(
        "INSERT OR IGNORE INTO kernel_attribution_run(attribution_id, dimension, run_id) VALUES (?, ?, ?)",
      );
      for (const { dimension, run_id } of ordered) member.run(id, dimension, run_id);
      return id;
    });
  }

  /** The caller's own retained attribution; anything else is indistinguishable from missing. */
  getAttribution(principal: Principal, id: string): AttributionRecord {
    const row = this.db
      .prepare(
        `SELECT * FROM kernel_attribution AS a WHERE a.id = ? AND a.user_id = ? AND ${LIVE_ATTRIBUTION}`,
      )
      .get(id, principal.userId, this.now().toISOString()) as Row | undefined | null;
    if (!row)
      throw kernelErrors.notFound(
        "归因结果不存在或已过期，请重新拆解",
        "该归因结果不存在或已过期，请对原卡片重新调用 explain。",
      );
    const parsed = FindingsShape.safeParse(JSON.parse(String(row.attribution_json)));
    if (!parsed.success)
      throw kernelErrors.notFound(
        "归因结果已过期，请重新拆解",
        "该归因结果已过期，请对原卡片重新调用 explain。",
      );
    const members = this.db
      .prepare("SELECT dimension, run_id FROM kernel_attribution_run WHERE attribution_id = ?")
      .all(id) as Row[];
    return {
      findings: parsed.data.findings,
      members: members.map((m) => ({
        dimension: text(m.dimension) ?? null,
        run_id: String(m.run_id),
      })),
    };
  }

  insertArtifact(
    artifact: Omit<KernelArtifactRecord, "archived_at" | "created_at" | "updated_at">,
  ): KernelArtifactRecord {
    const at = this.now().toISOString();
    this.db
      .prepare(
        "INSERT INTO kernel_artifact(id, owner_id, title, description, visibility, logic_pin_json, vintage_pin_json, clock_pin_json, view_spec_json, local_units_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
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
        artifact.local_units?.length ? JSON.stringify(artifact.local_units) : null,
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
      "id" | "logic_pin" | "vintage_pin" | "clock_pin" | "view_spec" | "local_units"
    >,
  ): void {
    this.db
      .prepare(
        "UPDATE kernel_artifact SET logic_pin_json = ?, vintage_pin_json = ?, clock_pin_json = ?, view_spec_json = ?, local_units_json = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
      )
      .run(
        JSON.stringify(update.logic_pin),
        JSON.stringify(update.vintage_pin),
        JSON.stringify(update.clock_pin),
        JSON.stringify(update.view_spec),
        update.local_units?.length ? JSON.stringify(update.local_units) : null,
        this.now().toISOString(),
        update.id,
        ownerId,
      );
  }

  /**
   * Boards showing the metric, one row per saved view that carries it there. A following pin points
   * to the latest version.
   */
  metricBoards(principal: Principal, id: string, version: string, latest: boolean) {
    return this.db
      .prepare(`
      SELECT DISTINCT b.id, b.title, json_extract(a.view_spec_json,'$.id') AS view_id
        FROM kernel_board b
        JOIN kernel_board_tile t ON t.board_id=b.id
        JOIN kernel_artifact a ON a.id=t.artifact_id
        JOIN json_each(a.logic_pin_json,'$.metrics') m
       WHERE b.archived_at IS NULL AND a.archived_at IS NULL
         AND (b.visibility='shared' OR b.owner_id=?)
         AND (a.visibility='shared' OR a.owner_id=?)
         AND json_extract(m.value,'$.unit_id')=?
         AND CASE WHEN json_extract(a.logic_pin_json,'$.mode')='follow' THEN ?
                  ELSE json_extract(m.value,'$.version')=? END
       ORDER BY b.title,b.id,view_id`)
      .all(principal.userId, principal.userId, id, Number(latest), version) as {
      id: string;
      title: string;
      view_id: string | null;
    }[];
  }

  listArtifacts(principal: Principal, search?: string): KernelArtifactRecord[] {
    const pattern = `%${(search ?? "").replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return (
      this.db
        .prepare(
          "SELECT * FROM kernel_artifact WHERE archived_at IS NULL AND (owner_id = ? OR visibility = 'shared') AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC, id",
        )
        .all(principal.userId, pattern) as Row[]
    ).map(toArtifact);
  }

  /** The live boards that show the view, by id; `sharedOnly` looks at team-shared ones alone. */
  liveBoardsShowing(id: string, { sharedOnly = false } = {}): string[] {
    const rows = this.db
      .prepare(`SELECT DISTINCT b.id FROM kernel_board_tile t JOIN kernel_board b ON b.id=t.board_id
        WHERE t.artifact_id=? AND b.archived_at IS NULL AND (? OR b.visibility='shared')
        ORDER BY b.id`)
      .all(id, Number(!sharedOnly)) as Row[];
    return rows.map((row) => String(row.id));
  }

  /** Writes only; `ViewService` decides whether the owner may change the view. */
  changeArtifact(
    principal: Principal,
    id: string,
    patch: { title: string; visibility: "shared" | "private" } | { restore: true },
  ): KernelArtifactRecord {
    const at = this.now().toISOString();
    if ("restore" in patch)
      this.db
        .prepare(
          "UPDATE kernel_artifact SET archived_at=NULL,updated_at=? WHERE id=? AND owner_id=?",
        )
        .run(at, id, principal.userId);
    else {
      const view = JSON.stringify({
        ...this.getArtifact(principal, id).view_spec,
        title: patch.title,
        space: patch.visibility === "shared" ? "shared" : "personal",
      });
      this.db
        .prepare(
          "UPDATE kernel_artifact SET title=?,visibility=?,view_spec_json=?,updated_at=? WHERE id=? AND owner_id=?",
        )
        .run(patch.title, patch.visibility, view, at, id, principal.userId);
    }
    return this.getArtifact(principal, id);
  }

  archiveArtifact(principal: Principal, id: string): KernelArtifactRecord {
    const at = this.now().toISOString();
    this.db
      .prepare(
        "UPDATE kernel_artifact SET archived_at = COALESCE(archived_at, ?), updated_at = ? WHERE id = ? AND owner_id = ?",
      )
      .run(at, at, id, principal.userId);
    return this.getArtifact(principal, id);
  }

  /**
   * Audit aggregates over `[since, now]`, newest entries first; rows carry identifiers only. The
   * breakdown of a filtered dimension keeps its other values, so a reader can switch between them.
   */
  auditOverview(filter: AuditFilter & { limit: number; offset: number }): KernelAuditOverview {
    const { where, args } = auditScope(filter);
    const counts = `count(*) AS count, count(*) FILTER (WHERE ${FAILED}) AS errors, coalesce(round(avg(duration_ms)), 0) AS avg_duration_ms`;
    const grouped = <K extends "user_id" | "action">(key: K) => {
      const others = auditScope({ ...filter, [key]: undefined });
      const groups = this.db
        .prepare(
          `SELECT ${key}, ${counts} FROM kernel_audit_log WHERE ${others.where} GROUP BY ${key} ORDER BY count DESC, ${key}`,
        )
        .all(...others.args) as (AuditCounts & Record<K, string>)[];
      return groups.map((g) => ({
        ...g,
        count: Number(g.count),
        errors: Number(g.errors),
        avg_duration_ms: Number(g.avg_duration_ms),
      }));
    };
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
            `SELECT action, error_code, count(*) AS count, max(created_at) AS last_seen FROM kernel_audit_log WHERE ${where} AND ${FAILED} GROUP BY action, error_code ORDER BY count DESC, last_seen DESC, action`,
          )
          .all(...args) as Row[]
      ).map((r) => ({
        action: String(r.action),
        error_code: text(r.error_code) ?? null,
        count: Number(r.count),
        last_seen: String(r.last_seen),
      })),
      friction: this.auditFriction(filter),
      recent,
      recent_total: Number(overview.count),
      source_titles: {},
    };
  }

  private auditFriction(filter: AuditFilter): AuditFriction {
    const { where, args } = auditScope(filter);
    const grouped = <K extends "error_code" | "target" | "unit_id">(
      predicate: string,
      ...keys: K[]
    ) => {
      const columns = ["action", "channel", ...keys].join(", ");
      const groups = this.db
        .prepare(
          `SELECT ${columns}, count(*) AS count, max(created_at) AS last_seen
           FROM (SELECT *, ${FRICTION_TARGET} AS target FROM kernel_audit_log)
           WHERE ${where} AND source IS NOT 'host_grounding' AND ${predicate}
           GROUP BY ${columns} ORDER BY count DESC, last_seen DESC, ${columns} LIMIT ${FRICTION_GROUPS}`,
        )
        .all(...args) as Row[];
      return groups.map((r) => ({
        ...(Object.fromEntries(keys.map((k) => [k, text(r[k]) ?? null])) as Record<
          K,
          string | null
        >),
        action: String(r.action),
        channel: (text(r.channel) as AuditChannel | undefined) ?? null,
        count: Number(r.count),
        last_seen: String(r.last_seen),
      }));
    };
    const empty = "outcome = 'ok' AND row_count = 0";
    return {
      unknown_references: grouped(
        "outcome = 'error' AND error_code IN ('REFERENCE_UNKNOWN', 'NOT_FOUND')",
        "error_code",
        "target",
      ),
      empty_queries: grouped(
        `${empty} AND action IN ('query', 'tool.query', 'artifact_run')`,
        "unit_id",
      ),
      zero_hit_searches: grouped(
        `${empty} AND action IN ('tool.lookup', 'list_dimension_values', 'tool.catalog')`,
      ),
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
        "INSERT INTO kernel_audit_log(user_id, action, channel, source, proposal_id, target_id, run_id, unit_id, unit_version, publication_version, sensitivity_tags_json, accessed_sources_json, suppressed_cell_count, censored_count, row_count, outcome, error_code, duration_ms, request_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        entry.user_id,
        entry.action,
        entry.channel ?? null,
        entry.source ?? null,
        entry.proposal_id ?? null,
        entry.target_id ?? null,
        entry.run_id ?? null,
        entry.unit_id ?? null,
        entry.unit_version ?? null,
        entry.publication_version ?? null,
        "[]",
        JSON.stringify(entry.accessed_sources ?? []),
        entry.suppressed_cell_count ?? 0,
        entry.has_censored_samples ? 1 : 0,
        entry.row_count ?? null,
        entry.outcome,
        entry.error_code ?? null,
        entry.duration_ms === undefined ? null : Math.round(entry.duration_ms),
        entry.request ? JSON.stringify(entry.request) : null,
        this.now().toISOString(),
      );
  }
}
