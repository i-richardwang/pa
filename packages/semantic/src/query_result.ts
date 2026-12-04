import type { Period } from "./time_contract.ts";

export type Scalar = string | number | boolean | null;
export type ResultRow = Record<string, Scalar>;
export type Wave = { id: string; date: string; title: string };
export interface SourceContext {
  actualThrough: string | null;
  availableThrough: string | null;
  occurrences?: Wave[];
}
export type TimeContext = Record<string, SourceContext>;
export interface Bucket extends Period {
  kind: "primary" | "comparison";
  observation?: { status: "observed" | "no_release" | "not_observed"; occurrence?: Wave };
}
export interface ColumnMetadata {
  key: string;
  title: string;
  role: "time" | "dimension" | "measure";
  label_for?: string;
  metric?: string;
  format?: "integer" | "decimal" | "percent" | "percentage_point" | "currency";
  decimals?: number;
  value_basis?: string;
  period?: Period;
  observation?: Bucket["observation"];
  periods?: (Bucket & { evaluated?: Period })[];
  drilldown_available?: boolean;
  user_note?: string | boolean;
}
export interface QueryResult {
  columns: ColumnMetadata[];
  rows: ResultRow[];
  summary_rows: ResultRow[];
  metadata: {
    as_of_month: string;
    time_context: TimeContext;
    observation_scopes: string[];
    org_scope_summary:
      | { kind: "all" }
      | { kind: "scoped"; organizations?: string[]; department_ids?: string[] };
    suppressed_count: number;
    suppressed_cells?: { row: number; column: string; summary: boolean }[];
    selection_scope: { anchor_bucket: number; limit?: number };
    duration_ms: number;
    snapshot_fingerprint: string;
    buckets: Bucket[];
  };
}
