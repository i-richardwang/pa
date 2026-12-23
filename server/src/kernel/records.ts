import type {
  AnalysisUnit,
  AttributionPayload,
  ClockSpec,
  CrystalBoxPayload,
  KernelDiagnostic,
  SuppressionContract,
  TrustBadge,
  ViewerContext,
  ViewSpec,
} from "@pa/kernel";
import type { ClockPin, LogicPin, VintagePin } from "../protocol/artifacts.ts";

/** The logic digest and suppression contract a run executed under. */
export interface RunGovernanceSnapshot {
  /** The shared view of another owner whose private units the run read. */
  artifact_id?: string;
  logic_digest: string;
  /** `CheckedGraph.suppression` at execution. */
  suppression: SuppressionContract;
}

/** Legacy or invalid persisted unit isolated instead of breaking workspace discovery. */
export interface QuarantinedUnit {
  id: string;
  version: string;
  title: string;
  diagnostics: KernelDiagnostic[];
}

export interface KernelRunRecord {
  /** Card handle: the run itself, or the comparison record that shows it against a reference. */
  id: string;
  /** The immutable aggregate run behind the card. */
  run_id: string;
  /** The run a comparison card is measured against. */
  reference_run_id?: string;
  view_spec: ViewSpec;
  user_id: string;
  trust_badge: TrustBadge;
  unit: AnalysisUnit;
  /** The metric behind the view when nobody named it; no unit table holds it. */
  recipe?: AnalysisUnit;
  clock: ClockSpec;
  params: Record<string, unknown>;
  publication_version: string;
  payload: CrystalBoxPayload;
  /** The caller's grant the payload took: narrowed by the view, and to the capabilities it used. */
  viewer: ViewerContext;
  governance: RunGovernanceSnapshot;
  created_at: string;
  expires_at: string;
}

/** A run an attribution read: for one dimension, or for all of it when `dimension` is null. */
export interface AttributionMember {
  dimension: string | null;
  run_id: string;
}
export interface AttributionRecord {
  payload: AttributionPayload;
  members: AttributionMember[];
}

/** Logic pin; `params` travel with the logic because they parameterize the same unit. */
export interface KernelArtifactRecord {
  view_spec: ViewSpec;
  id: string;
  owner_id: string;
  title: string;
  description?: string;
  visibility: "private" | "shared";
  logic_pin: LogicPin;
  vintage_pin: VintagePin;
  clock_pin: ClockPin;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
}
