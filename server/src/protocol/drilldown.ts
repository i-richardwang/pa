import type { Scalar, ScalarType } from "@pa/kernel/protocol";

export interface DrilldownColumn {
  key: string;
  title: string;
  scalar: ScalarType;
  /** Initial display only. All returned columns have already passed the same record checks. */
  recommended?: boolean;
}

/** Real-name records behind one aggregate cell; only ever delivered to the authorized console. */
export interface DrilldownPage {
  run_id: string;
  title: string;
  measure: string;
  measure_title: string;
  kind: "records" | "denominator";
  unique_entity: boolean;
  scope: "cell" | "overall";
  coordinates: { key: string; title: string; value: Scalar }[];
  clock_label?: string;
  total_records: number;
  total_matched: number;
  offset: number;
  limit: number;
  has_more: boolean;
  publication_version: string;
  columns: DrilldownColumn[];
  rows: Record<string, Scalar>[];
}
