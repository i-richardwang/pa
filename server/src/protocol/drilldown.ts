import type { Scalar, ScalarType } from "@pa/kernel/protocol";

export interface DrilldownColumn {
  key: string;
  title: string;
  scalar: ScalarType;
}

/** Real-name records behind one aggregate cell; only ever delivered to the authorized console. */
export interface DrilldownPage {
  run_id: string;
  title: string;
  total_matched: number;
  offset: number;
  limit: number;
  has_more: boolean;
  publication_version: string;
  columns: DrilldownColumn[];
  rows: Record<string, Scalar>[];
}
