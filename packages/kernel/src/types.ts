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

export type IdentityClass = "entity_key" | "anonymous_key" | "join_only_pseudonym";

/** Column type as seen by graph nodes after scan-boundary governance has been applied. */
export interface ColumnType {
  scalar: ScalarType;
  title: string;
  quantity?: QuantityKind;
  identity?: { entity: string; class: IdentityClass; person: boolean };
  sensitivity: string[];
  role: "dimension" | "measure";
  /** Listed in the strict-anonymous source's `safe_slice_dimensions`. */
  safe_slice: boolean;
  /** The source's declared time column, usable in strict-anonymous time filters. */
  time_column: boolean;
  /** Value derives from a k-anonymity-guarded aggregate; true iff `suppression_flags` is non-empty. */
  k_protected?: boolean;
  /** Internal `__k_sup_*` boolean columns; the value is masked when any flag is not FALSE. */
  suppression_flags?: string[];
  /** Raw non-slicing response value from a strict-anonymous source, legal inside measure `where`. */
  anonymous_answer?: boolean;
  /** Row-level value selected by a condition on a k-anonymity source; cannot be summarized directly. */
  conditional_derived?: boolean;
  /** Columns whose non-null rows are the real support of this value (it masks them via coalesce). */
  non_null_deps?: string[];
}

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
  count: number;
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
