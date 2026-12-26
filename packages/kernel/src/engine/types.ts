import type { TimeUnit, ValueUnit } from "../protocol/schema_primitives.ts";
import type { ExecutionMeta, QuantityKind, ScalarType, TimeGrain } from "../protocol/types.ts";
import type { Expr, PhysicalScalarType } from "./ir.ts";

/** One org-authorization layer: a row passes when any of its grants admits it. */
export interface OrgClause {
  orgs: string[];
  /** Department ids: a row is granted when its `/id1/id2/` path holds the id as a whole segment. */
  dept_ids: string[];
}

export interface DrilldownSourceAccess {
  /** 允许读取的非 PII 分析列（白名单） */
  readonly columns: readonly string[];
  /** 允许在受控明细下钻中读取的 PII 列（白名单） */
  readonly pii_columns: readonly string[];
}

/** 普通分析查看者：类型上不存在任何 PII / 下钻字段，结构上无法触发实名路径 */
export interface AnalysisViewer {
  readonly mode: "analysis";
  readonly viewer_id: string;
  /**
   * Org authorization in conjunctive normal form: the base grant and each clause of the view's
   * `org_scope` are separate clauses, and a row is readable only when every clause admits it. `[]`
   * is unrestricted.
   */
  readonly org_clauses: readonly OrgClause[];
  /**
   * 按数据源的列白名单。
   * `"all"` 表示放行治理策略允许的全部源与非 PII 列（供语义包校验器与本地开放模式使用）；
   * 否则缺席的源不可访问，缺席的列不可访问。
   */
  readonly sources: "all" | Readonly<Record<string, readonly string[]>>;
}

/** 受控明细下钻查看者：仅由受控下钻入口构造 */
export interface DrilldownViewer {
  readonly mode: "drilldown";
  readonly viewer_id: string;
  readonly org_clauses: readonly OrgClause[];
  readonly sources: "all" | Readonly<Record<string, DrilldownSourceAccess>>;
}

export type ViewerContext = AnalysisViewer | DrilldownViewer;

/** Exact physical column origin tracked across graph operators. */
export interface SourceColumnRef {
  readonly source: string;
  readonly column: string;
}

/** Visibility of an identity column after scan-boundary governance. */
type IdentityClass = "entity_key" | "join_only_pseudonym";

/**
 * Structural grain key of one scan instance, carried by the source column and its plain copies.
 * `id` is the originating namespace, refreshed on inner joins unless period-equated.
 */
export type GrainRole =
  | { id: string; kind: "unit" }
  | { id: string; kind: "period"; grain: TimeGrain };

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
 * `cropped_org`: column above the organization level the viewer was granted (or a value derived
 * from it);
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
  value_unit?: ValueUnit;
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
  origins?: readonly SourceColumnRef[];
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
  /** Pre-aggregation rows of its group a cell counts; absent when it counts all of them. */
  row_filter?: Expr;
  /** Pre-aggregation columns the checking viewer may read as drilldown records. */
  readable_columns: string[];
}

export interface RelationBase {
  columns: Record<string, ColumnType>;
  clocked: boolean;
  /** Output columns are fixed by the query rather than inherited from a whole-table scan. */
  explicit_columns: boolean;
  org_context: string | null;
  org_columns: string[];
  /** Deduplicated sorted `(source, column)` dependencies read up to this node. */
  accessed_sources: Record<string, string[]>;
  /** Non-PII columns present in the source and policy, but absent from the viewer's grant. */
  withheld_unauthorized?: string[];
  /** PII columns present in the source and policy, withheld from the viewer's logical scope. */
  withheld_pii?: string[];
  /** Withheld columns (unauthorized or PII) guaranteed non-null in this relation. */
  withheld_non_null?: string[];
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
  /** A join may have repeated a record, so rows outnumber the distinct entities they hold. */
  repeats_records?: boolean;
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
  /** Flags marking a whole upstream group below k; no later rollup or `semi` join counts it. */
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

export interface CensoredCount {
  node_id: string;
  clock_label: string;
  /** `null` when the row count or distinct support of the excluded samples falls below k. */
  count: number | null;
  suppressed?: true;
  amount: number;
  unit: TimeUnit;
}

export interface ExecutionTrace extends ExecutionMeta {
  censored_counts: CensoredCount[];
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
