import type {
  AlignedComparison,
  AnalysisUnit,
  AttributionPayload,
  ClockSpec,
  CrystalBoxPayload,
  ExecutionResult,
  KernelDiagnostic,
  SuppressionContract,
  ViewSpec,
} from "@pa/kernel";
import type { RecordedRunViewer } from "../platform/access.ts";
import type { ClockPin, LogicPin, VintagePin } from "../protocol/artifacts.ts";

/** The logic digest and suppression contract a run executed under. */
export interface RunGovernanceSnapshot {
  /** The shared view of another owner whose private units the run read. */
  artifact_id?: string;
  /** Identifies the named view for restoring its wording after edits. Confers no access. */
  source_view_id?: string;
  /** Marks an internal companion or slice run created by `AttributionService`. */
  internal_attribution?: true;
  logic_digest: string;
  /** `CheckedGraph.suppression` at execution. */
  suppression: SuppressionContract;
}

/** Exact columns read and suppression thresholds enforced for one certified evidence figure. */
export interface EvidenceGovernance {
  accessed_sources: Record<string, string[]>;
  suppression: SuppressionContract;
}

/** Legacy or invalid persisted unit isolated instead of breaking workspace discovery. */
export interface QuarantinedUnit {
  id: string;
  version: string;
  title: string;
  diagnostics: KernelDiagnostic[];
}

/**
 * What a run computed, which never changes. Permission-dependent fields (`can_drilldown`,
 * `drilldown_dimensions`, reading, diffs) are projected live by `projectCard`; only the pure
 * structural `drillable_dimensions` of a drillable graph are retained here.
 */
export type RunValues = Pick<
  CrystalBoxPayload,
  "columns" | "rows" | "overall_row" | "effective_watermarks"
> &
  Pick<ExecutionResult, "meta" | "run_facts"> & {
    /** Output dimension keys of a structurally drillable graph; independent of user permissions. */
    drillable_dimensions?: string[];
  };
/** The comparison links two immutable runs. Its alignment is computed after admitting both. */
export type StoredComparison = Pick<AlignedComparison, "kind" | "reference_run_id" | "slice">;

export interface KernelRunRecord {
  /** Card handle: the run itself, a comparison record, or a presentation over either. */
  id: string;
  /** The immutable aggregate run behind the card. */
  run_id: string;
  /** The comparison record handle when the card compares two runs. */
  comparison_id?: string;
  /** Of a comparison card, and measured against the run it names. */
  comparison?: StoredComparison;
  view_spec: ViewSpec;
  user_id: string;
  /** The composed view, whose `status` is the trust of the run as a whole. */
  unit: AnalysisUnit;
  /** Reachable run-local definitions used by this run, sorted by id; no unit table holds them. */
  local_units?: AnalysisUnit[];
  clock: ClockSpec;
  params: Record<string, unknown>;
  publication_version: string;
  values: RunValues;
  /** The caller's analysis grant footprint actually accessed by the run (never includes drilldown). */
  viewer: RecordedRunViewer;
  governance: RunGovernanceSnapshot;
  created_at: string;
  expires_at: string;
}

/** A run an attribution read: for one dimension, or for all of it when `dimension` is null. */
export interface AttributionMember {
  dimension: string | null;
  run_id: string;
}
/** What an attribution found; the card it explains names it when it is read. */
export type AttributionFindings = Omit<
  AttributionPayload,
  "run_id" | "title" | "trust_badge" | "scope" | "current_label" | "reference_label"
>;
export interface AttributionRecord {
  findings: AttributionFindings;
  members: AttributionMember[];
}

export interface KernelArtifactRecord {
  view_spec: ViewSpec;
  /** Reachable run-local definitions owned by this saved view, sorted by id. */
  local_units?: AnalysisUnit[];
  id: string;
  owner_id: string;
  title: string;
  description?: string;
  visibility: "private" | "shared";
  /** The stored pin retains execution bindings. Clients read arguments by metric in view_spec. */
  logic_pin: LogicPin & { params: Record<string, unknown> };
  vintage_pin: VintagePin;
  clock_pin: ClockPin;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}
