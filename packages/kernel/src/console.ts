import type { ViewSpec } from "./view.ts";
import type { AnalysisUnit, ParamDef } from "./ir.ts";
import type { ArtifactDriftReport } from "./lifecycle.ts";
import type { BaselineDeltaEntry, CrystalBoxPayload, DiffSummary } from "./protocol.ts";
import type { ClockSpec, SavedArtifactSpec } from "./temporal.ts";
import type { Scalar, ScalarType } from "./types.ts";

/** Artifacts, boards, workspace, audit and agent views the web console reads over RPC and SSE. */

export interface MetricPin {
  unit_id: string;
  version: string;
  status: AnalysisUnit["status"];
  title?: string;
}

export interface LogicPin {
  mode: "pinned" | "follow";
  unit_id: string;
  unit_version: string;
  unit_status: AnalysisUnit["status"];
  /** First-class metric pins for saved Views (1..N metrics). */
  metrics?: MetricPin[];
  params: Record<string, unknown>;
  /** Closure digest when the artifact was saved; drift compares it with today's. */
  logic_digest: string;
}

export interface VintagePin {
  mode: "pinned" | "latest";
  publication_version: string;
  effective_watermarks: Record<string, string>;
}

export interface ClockPin {
  mode: "fixed" | "relative";
  clock_spec: ClockSpec;
  relative?: Extract<SavedArtifactSpec["clock_pin"], { mode: "relative" }>["spec"];
  resolved_points: string[];
}

export type ArtifactDrift = ArtifactDriftReport | { status: "unavailable"; message: string };

export interface ArtifactView {
  view_spec?: ViewSpec;
  id: string;
  title: string;
  description?: string;
  owner: "self" | "shared";
  visibility: "private" | "shared";
  logic_pin: LogicPin;
  vintage_pin: VintagePin;
  clock_pin: ClockPin;
  archived: boolean;
  updated_at: string;
  drift: ArtifactDrift;
}

export interface ResolvedPins {
  logic: { mode: "pinned" | "latest"; unit_id: string; unit_version: string };
  vintage: { mode: "pinned" | "latest"; publication_version: string };
  /** `trial`: an explicit one-off clock replaced the clock pin. */
  clock: { mode: "fixed" | "relative" | "trial"; clock_spec: ClockSpec };
}

export interface WorkspaceColumn {
  name: string;
  title: string;
  scalar: ScalarType;
  quantity?: string;
  ordered_values?: string[];
  identity?: string;
}

export interface WorkspaceSource {
  id: string;
  title: string;
  role: string;
  privacy_tier: string;
  time_column: string;
  time_grain: string;
  watermark: string | null;
  org_context?: string;
  k_anonymity?: number;
  safe_slice_dimensions?: string[];
  columns: WorkspaceColumn[];
  /** Columns the caller may not read: real-name or sensitive without a grant. */
  withheld_columns: string[];
}

export type OfficialViewSummary = Omit<ViewSpec, "space" | "assertions" | "invariants">;

export interface WorkspaceUnit {
  domain?: string;
  primary_measure?: string;
  id: string;
  version: string;
  title: string;
  description?: string;
  params: ParamDef[];
  output: string;
  node_ids: { id: string; op: string; label?: string }[];
}

/** Certified units the caller can see, with the regression coverage the console catalog shows. */
export interface CertifiedUnitView extends WorkspaceUnit {
  sources: string[];
  calls: { unit_id: string; version?: string }[];
  assertion_count: number;
}

export interface LiveGovernanceInfo {
  publication_version: string;
  published_at: string;
  /** Watermarks of the sources the caller may read. */
  watermarks: Record<string, string>;
  /** Sensitivity domains of the governance the caller reads under. */
  sensitivities: string[];
  /** Immutable publications retained for pinned replays, newest first. */
  history_vintages: string[];
}

export interface AuditCounts {
  count: number;
  errors: number;
  avg_duration_ms: number;
}

export interface AuditLogEntry {
  id: number;
  user_id: string;
  action: string;
  run_id?: string;
  unit_id?: string;
  unit_version?: string;
  publication_version?: string;
  sensitivity_tags: string[];
  suppressed_cell_count: number;
  censored_count: number;
  row_count: number | null;
  outcome: "ok" | "error";
  error_code: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface KernelAuditOverview {
  overview: AuditCounts & { active_users: number };
  by_user: (AuditCounts & { user_id: string })[];
  by_action: (AuditCounts & { action: string })[];
  error_groups: { action: string; error_code: string | null; count: number; last_seen: string }[];
  recent: AuditLogEntry[];
  recent_total: number;
}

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

export type BoardPreset = "dashboard" | "report";
export type BoardVisibility = "private" | "shared";

export interface TileLayout {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoardSummary {
  id: string;
  title: string;
  description?: string;
  preset: BoardPreset;
  visibility: BoardVisibility;
  owner: "self" | "shared";
  archived: boolean;
  tile_count: number;
  /** Some artifact tile's logic, closure or vintage pin lags its upstream. */
  has_drift: boolean;
  created_at: string;
  updated_at: string;
}

type TileBase = { id: string; layout: TileLayout; position: number };
export type BoardTileView =
  | (TileBase & { kind: "markdown"; markdown_text: string })
  | (TileBase & {
      kind: "artifact";
      available: true;
      artifact_id: string;
      artifact: ArtifactView;
      has_drift: boolean;
    })
  /** The caller cannot read the artifact; nothing about it is disclosed. */
  | (TileBase & { kind: "artifact"; available: false; message: string });

export interface BoardView extends BoardSummary {
  tiles: BoardTileView[];
}

export interface TileRun {
  tile_id: string;
  artifact_id: string;
  payload: CrystalBoxPayload;
  drift: ArtifactDrift;
  resolved_pins: ResolvedPins;
}

/** Pinned and latest runs side by side; deltas read latest minus pinned. */
export interface TileDriftComparison {
  tile_id: string;
  artifact_id: string;
  drift: ArtifactDrift;
  /** Structural diff when the pinned and latest runs executed different logic versions. */
  diff?: DiffSummary;
  pinned: CrystalBoxPayload;
  latest: CrystalBoxPayload;
  /** False when key columns differ or no numeric measure is shared between the two runs. */
  comparable: boolean;
  deltas: BaselineDeltaEntry[];
  suppressed_delta_count: number;
}

export interface TileUpgrade {
  tile_id: string;
  artifact: ArtifactView;
  payload: CrystalBoxPayload;
  resolved_pins: ResolvedPins;
}

export type AgentToolStatus = "running" | "succeeded" | "failed";

/** Everything an agent turn streams to the browser; tool progress never carries arguments or SQL. */
export type AgentEvent =
  | { type: "session"; session_id: string; title: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_status"; call_id: string; tool: string; title: string; status: AgentToolStatus }
  | { type: "card"; run_id: string; payload: CrystalBoxPayload }
  | { type: "error"; code: string; message: string }
  | { type: "done"; session_id?: string; run_ids: string[] };

export type AgentCard =
  | { run_id: string; unavailable: false; payload: CrystalBoxPayload }
  | { run_id: string; unavailable: true; reason: string };

export interface AgentSessionRecord {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface AgentTurnRecord {
  id: number;
  role: "user" | "assistant";
  content: string;
  run_ids: string[];
  created_at: string;
}

export interface AgentTurnView extends Omit<AgentTurnRecord, "run_ids"> {
  cards: AgentCard[];
  redacted?: boolean;
}

export interface AgentSessionView extends AgentSessionRecord {
  turns: AgentTurnView[];
}
