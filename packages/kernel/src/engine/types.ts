import type { CensoredCount, QuantityKind, ScalarType } from "../protocol/types.ts";

/** Exact storage type of a column, verified against the live relation's schema. */
export type PhysicalScalarType =
  | "utf8"
  | "boolean"
  | "date"
  | "timestamp"
  | "timestamptz"
  | "int32"
  | "int64"
  | "float32"
  | "float64"
  | "decimal";
export const PHYSICAL_SCALAR: Readonly<Record<PhysicalScalarType, ScalarType>> = {
  utf8: "string",
  boolean: "boolean",
  date: "date",
  timestamp: "timestamp",
  timestamptz: "timestamp",
  int32: "number",
  int64: "number",
  float32: "number",
  float64: "number",
  decimal: "number",
};
/** Storage type a scalar uniquely determines; multi-representation scalars (`number`, `timestamp`) stay `undefined` (fail-closed). */
export const defaultPhysicalType = (scalar: ScalarType): PhysicalScalarType | undefined =>
  scalar === "string" ? "utf8" : scalar === "boolean" || scalar === "date" ? scalar : undefined;

/** One org-authorization layer: a row passes when any of its grants admits it. */
export interface OrgClause {
  orgs: string[];
  /** Department ids: a row is granted when its `/id1/id2/` path holds the id as a whole segment. */
  dept_ids: string[];
  /** Canonical `/id1/id2/` subtree prefixes, for grants recorded as paths. */
  dept_paths?: string[];
}

export interface ViewerContext {
  viewer_id: string;
  /**
   * Org authorization in conjunctive normal form: the base grant and each request-level narrowing
   * are separate clauses, and a row is readable only when every clause admits it. `[]` is
   * unrestricted.
   */
  org_clauses: OrgClause[];
  capabilities: {
    pii_drilldown: boolean;
    sensitivities: string[];
  };
}

/** Visibility of an identity column after scan-boundary governance. */
type IdentityClass = "entity_key" | "join_only_pseudonym";

/** Structural grain key of one scan instance, carried by the source column and its plain copies. */
export interface GrainRole {
  /** Originating grain namespace (`<node_id>:<source_id>`, refreshed on inner joins unless period-equated). */
  id: string;
  kind: "unit" | "period";
}

/**
 * Fail-closed additivity proof of a `quantity === "stock"` column, a 4-state lattice whose absence
 * (or `unsummable`) always forbids SUM:
 * - `single`: at most one observation per unit (single-period read or unit-deduped).
 * - `per_period`: one observation per `(unit, period)`; SUM must group by `period`, and deduping by
 *   the non-null `unit` keys (when known) collapses it to `single`.
 * - `unsummable`: no proof (fan-out, union, window, unverified grouping).
 */
export type StockProof =
  | { kind: "single" }
  | { kind: "per_period"; period: string; unit?: string }
  | { kind: "unsummable" };

export const SINGLE_STOCK: StockProof = { kind: "single" };
export const UNSUMMABLE_STOCK: StockProof = { kind: "unsummable" };

/**
 * `cropped_org`: coarser org column of a dept-path-cropped read (or a value derived from it);
 * `unreadable`: such a column from the right side of an entity left join, whose unmatched siblings
 * were cropped away.
 */
export type ScopeTag = "cropped_org" | "unreadable";

/** Entity-layer derivation taint that `k_guard` checks before grouping or summarizing a column. */
interface GuardTaint {
  /** Value selected by a row condition (CASE WHEN, cross-entity window). */
  conditional?: true;
  /** Value copied across entities by a window (cannot group). */
  cross_entity?: true;
  /** Columns whose non-null rows are the real support (hidden by coalesce). */
  non_null_deps?: string[];
}

/** Column type as seen by graph nodes after scan-boundary governance has been applied. */
export interface ColumnType {
  scalar: ScalarType;
  /** Exact storage type; `undefined` when unknown (e.g. numeric arithmetic), never trusted as exact. */
  physical_type?: PhysicalScalarType;
  title: string;
  quantity?: QuantityKind;
  /** Declared logical category order for string dimensions (propagated to charts and sorting). */
  ordered_values?: string[];
  /** `subject`: the key identifies the relation's own rows rather than a referenced entity. */
  identity?: { entity: string; class: IdentityClass; person: boolean; subject: boolean };
  /** Some row may hold NULL (outer-join padding, nullable source data, partial expressions). */
  nullable: boolean;
  grain_role?: GrainRole;
  /** Additivity proof of a `quantity === "stock"` column; absence means unsummable. */
  stock?: StockProof;
  scope_tag?: ScopeTag;
  /** Value distinguishes individual rows (ranking window, derivation of a person key). */
  row_identifying?: boolean;
  /** Organization, time, safe-slice or clock column whose values are publishable as group keys. */
  public_group_key?: boolean;
  sensitivity: string[];
  role: "dimension" | "measure";
  /** Cohort columns only: internal `__k_sup_*` boolean columns; the value is masked unless all are FALSE. */
  suppression_flags?: string[];
  guard_taint?: GuardTaint;
}

export interface KGuard {
  /** Distinct-count entity key column present in the guarded `EntityRelation`. */
  key: string;
  k: number;
}

/** The single aggregation a cohort cell can be expanded through into entity records. */
export interface DrillLineage {
  pre_node_id: string;
  agg_node_id: string;
  /** Output column key -> pre-aggregation group_by column key. */
  output_to_group: Record<string, string>;
  /** True when the aggregate's input relation itself carries `__clock_label`. */
  pre_clocked: boolean;
  /** Entity-side k-anonymity guard re-verified live on the cell's own rows before drilldown. */
  k_guard?: KGuard;
  /** Pre-aggregation columns the checking viewer may read as drilldown records. */
  readable_columns: string[];
}

export interface RelationBase {
  columns: Record<string, ColumnType>;
  clocked: boolean;
  org_context: string | null;
  org_columns: string[];
  sensitivity: string[];
  /** Column sets proven unique per clock point; `[]` inside means at most one row. */
  unique_keys: string[][];
  sources: string[];
}

/** Layer 1: RLS-scoped, pseudonymized entity rows; never output under k-anonymity. */
export interface EntityRelation extends RelationBase {
  layer: "entity";
  /** Entities whose keys identify individual rows. */
  row_entities: string[];
  /** Row-identifying key of this stream (e.g. `employee_id`, never a foreign key such as `manager_id`). */
  primary_key?: string;
  k_guard?: KGuard;
  withheld_pii: string[];
  /** Rows are still individual records of a drillable entity source. */
  drillable_base: boolean;
  /**
   * PC-taint: some non-passthrough operator in this relation's history read a `cropped_org`
   * column, so its row set, cardinality or match status may encode the dept-path crop.
   */
  org_tainted?: boolean;
}

/** Layer 2: aggregated cells; values below k are already NULL in SQL. */
export interface CohortRelation extends RelationBase {
  layer: "cohort";
  /** Every `__k_sup_*` boolean column carried by this relation's SQL. */
  suppression_flags: string[];
  /** Flags marking a whole upstream group below k; excluded by later `count(*)`. */
  row_suppression_flags: string[];
  k_anonymity: number;
  /** Some upstream source is strict-anonymous. */
  from_anonymous: boolean;
  drill_source?: DrillLineage;
}

export type RelationType = EntityRelation | CohortRelation;

/** Cohort or censor suppression enforced by one checked graph node. */
export interface SuppressionGate {
  node_id: string;
  k: number;
  /** Groups below `k` are dropped (HAVING) rather than masked. */
  having_min_support: boolean;
  /** Sorted output columns masked below `k`. */
  masked_columns: string[];
}

/** Every k-anonymity threshold a checked graph enforced; a cached result is valid only under it. */
export interface SuppressionContract {
  /** Effective `k_anonymity` of every catalog source read by the checked graph. */
  source_k: Record<string, number>;
  /** Per-node cohort / censor suppression gates enforced by the checked graph. */
  gates: SuppressionGate[];
}

export interface AuditRecord {
  audit_id: string;
  viewer_id: string;
  unit_id: string;
  unit_version: string;
  unit_status: "draft" | "derived" | "certified";
  vintage: string;
  effective_watermarks: Record<string, string>;
  clock_points: string[];
  censored_counts: CensoredCount[];
  suppressed_cell_count: number;
  executed_at: string;
}
