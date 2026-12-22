import type {
  AnalysisUnit,
  ClockSpec,
  CrystalBoxPayload,
  KernelDiagnostic,
  SuppressionContract,
  TrustBadge,
  ViewerContext,
  ViewSpec,
} from "@pa/kernel";
import type { ScopedOrgScope } from "@pa/kernel/protocol";
import type { ClockPin, LogicPin, VintagePin } from "../protocol/artifacts.ts";

/** Logic digest, suppression contract and viewport org filters a run executed under. */
export interface RunGovernanceSnapshot {
  artifact_id?: string;
  logic_digest: string;
  /** `CheckedGraph.suppression` at execution; absent on older rows, so their cards fail closed. */
  suppression?: SuppressionContract;
  /** Request-level viewport org filter active during execution; re-applied on card actions. */
  org_filter?: ScopedOrgScope;
  /** Additional chained viewport org filters when more than one filter was active. */
  org_filters?: ScopedOrgScope[];
}

/** The viewport org filters a run executed under, in the order they were applied. */
export function savedOrgFilters(governance?: RunGovernanceSnapshot): ScopedOrgScope[] {
  return [
    ...(governance?.org_filter ? [governance.org_filter] : []),
    ...(governance?.org_filters ?? []),
  ];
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
  clock: ClockSpec;
  params: Record<string, unknown>;
  publication_version: string;
  payload: CrystalBoxPayload;
  /** Viewer scope the payload was produced under; a run recorded without one fails closed. */
  viewer?: ViewerContext;
  /** Effective governance and logic digest at execution time; absent on legacy runs (fail closed). */
  governance?: RunGovernanceSnapshot;
  created_at: string;
  expires_at: string;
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
