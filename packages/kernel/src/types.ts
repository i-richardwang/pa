export type ScalarType = "string" | "number" | "boolean" | "date" | "timestamp";
export type QuantityKind = "stock" | "flow" | "rate" | "duration" | "attribute";
export type PrivacyTier = "governed_business" | "strict_anonymous";
export type SourceRole =
  | "entity_state"
  | "entity_event"
  | "entity_survival"
  | "org_aggregate"
  | "anonymous_survey"
  | "process_event";
export type TimeGrain = "day" | "month" | "wave" | "year";
export type Scalar = string | number | boolean | null;

export interface ViewerContext {
  viewer_id: string;
  /** Organization names, or `["*"]` for every organization. */
  authorized_orgs: string[];
  /** Normalized `/id1/id2/` subtree prefixes. */
  authorized_dept_paths?: string[];
  capabilities: {
    pii_drilldown: boolean;
    sensitivities: string[];
  };
}

export const DIAGNOSTIC_CODES = [
  "GRAPH_INVALID",
  "REFERENCE_UNKNOWN",
  "PARAM_INVALID",
  "TYPE_MISMATCH",
  "COLUMN_CONFLICT",
  "TIME_BINDING_INVALID",
  "CLOCK_INVALID",
  "CATALOG_INVALID",
  "PII_UNAUTHORIZED",
  "IDENTITY_LEAK_FORBIDDEN",
  "ANONYMOUS_ENTITY_JOIN_FORBIDDEN",
  "STRICT_ANONYMOUS_FILTER_FORBIDDEN",
  "STRICT_ANONYMOUS_GROUP_FORBIDDEN",
  "SURVIVAL_REQUIRES_SCOPED_ANCHOR",
  "ORG_ATTRIBUTION_AMBIGUOUS",
  "SENSITIVITY_UNAUTHORIZED",
  "ADDITIVITY_VIOLATION",
  "K_ANONYMITY_ROW_OUTPUT_FORBIDDEN",
  "PLUGIN_NOT_REGISTERED",
  "PLUGIN_OUTPUT_INVALID",
  "LIFECYCLE_INVALID",
  "SYNTAX_ERROR",
] as const;
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

export interface KernelDiagnostic {
  code: DiagnosticCode;
  /** Graph node the diagnostic belongs to, or `""` for unit-level problems. */
  node_id: string;
  message: string;
  suggestion: string;
}

export class KernelError extends Error {
  readonly diagnostics: KernelDiagnostic[];
  constructor(diagnostics: KernelDiagnostic[]) {
    super(diagnostics.map((d) => `${d.code}: ${d.message}`).join("\n"));
    this.name = "KernelError";
    this.diagnostics = diagnostics;
  }
}

export function diagnostic(
  code: DiagnosticCode,
  node_id: string,
  message: string,
  suggestion: string,
): KernelDiagnostic {
  return { code, node_id, message, suggestion };
}

/** Visibility of an identity column after scan-boundary governance. */
export type IdentityClass = "entity_key" | "join_only_pseudonym";

/** `stock_period` of a stock column whose rows may repeat one entity's stock (fan-out, union). */
export const DUPLICATED_PERIOD = "duplicated";

/** Column type as seen by graph nodes after scan-boundary governance has been applied. */
export interface ColumnType {
  scalar: ScalarType;
  title: string;
  quantity?: QuantityKind;
  /** `subject`: the key identifies the relation's own rows rather than a referenced entity. */
  identity?: { entity: string; class: IdentityClass; person: boolean; subject: boolean };
  /**
   * Stock columns only: canonical period key (`<source>:<time_col>`) a sum must group by, or
   * `DUPLICATED_PERIOD` when the same stock may appear on several rows and can never be summed.
   */
  stock_period?: string;
  /** Canonical period identity (`<source>:<time_col>`) carried by a source time column and its copies. */
  period_key?: string;
  /** Non-null org-scope grain key of an `org_aggregate` scan for that scan's `period_key`. */
  org_grain_period?: string;
  /** Coarser org column of a stream cropped by dept-path RLS without full-org grant. */
  rls_cropped_org?: boolean;
  /** Coarser org column brought from the right side of a left join whose rows were dept-path cropped. */
  cropped_right_org?: boolean;
  /** Value distinguishes individual rows (ranking window, derivation of a person key). */
  row_identifying?: boolean;
  /** Organization, time, safe-slice or clock column whose values are publishable as group keys. */
  public_group_key?: boolean;
  sensitivity: string[];
  role: "dimension" | "measure";
  /** Cohort columns only: internal `__k_sup_*` boolean columns; the value is masked unless all are FALSE. */
  suppression_flags?: string[];
  /** Entity columns under `k_guard` only: value selected by a row condition (CASE WHEN, cross-entity window). */
  conditional_derived?: boolean;
  /** Entity columns under `k_guard` only: value copied across entities by a window (cannot group). */
  cross_entity_derived?: boolean;
  /** Entity columns under `k_guard` only: columns whose non-null rows are the real support (hidden by coalesce). */
  non_null_deps?: string[];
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
  /** Row membership depends on a coarser org column cropped by dept-path RLS. */
  rls_cropped_org_filtered?: boolean;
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

export interface KernelCell {
  value: Scalar;
  suppressed?: true;
}
export type KernelRow = Record<string, KernelCell>;

export interface OutputColumn {
  key: string;
  title: string;
  scalar: ScalarType;
  role: "clock" | "dimension" | "measure";
  quantity?: QuantityKind;
  suppressible: boolean;
}

export interface CensoredCount {
  node_id: string;
  clock_label: string;
  /** `null` when a k-guarded stream had fewer than k (but some) immature samples. */
  count: number | null;
  suppressed?: true;
  amount: number;
  unit: "day" | "month" | "year";
}

export interface ExecutionMeta {
  vintage: string;
  clock_points: string[];
  effective_watermarks: Record<string, string>;
  censored_counts: CensoredCount[];
  suppressed_cell_count: number;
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

export interface NarrativeReport {
  title: string;
  trust_badge: "certified" | "derived" | "draft";
  diff_from_certified?: string;
  effective_dates: Record<string, string>;
  steps: string[];
}
