import type { Role } from "./platform.ts";
import type { GovernancePolicy } from "./policy.ts";
import type { TrustBadge } from "./schema_primitives.ts";
import type { ViewSpec } from "./view_spec.ts";
import type { AnalysisUnit, ParamDef } from "./ir.ts";
import type { QueryComparison, CrystalBoxPayload } from "./card.ts";
import type { ArtifactDriftReport, DiffSummary } from "./lifecycle.ts";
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
  mode: SavedArtifactSpec["logic_pin"]["mode"];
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
  mode: SavedArtifactSpec["vintage_pin"]["mode"];
  publication_version: string;
  effective_watermarks: Record<string, string>;
}

export interface ClockPin {
  mode: SavedArtifactSpec["clock_pin"]["mode"];
  clock_spec: ClockSpec;
  relative?: Extract<SavedArtifactSpec["clock_pin"], { mode: "relative" }>["spec"];
  resolved_points: string[];
}

export type ArtifactDrift = ArtifactDriftReport | { status: "unavailable"; message: string };

export interface ArtifactView {
  view_spec: ViewSpec;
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
  logic: { mode: LogicPin["mode"]; unit_id: string; unit_version: string };
  vintage: { mode: VintagePin["mode"]; publication_version: string };
  /** `trial`: an explicit one-off clock replaced the clock pin. */
  clock: { mode: ClockPin["mode"] | "trial"; clock_spec: ClockSpec };
}

export interface WorkspaceColumn {
  hidden?: boolean;
  groupable?: boolean;
  display_order?: number;
  description?: string;
  name: string;
  title: string;
  scalar: ScalarType;
  quantity?: string;
  ordered_values?: string[];
  identity?: string;
}

export interface WorkspaceSource {
  org_hierarchy?: string[];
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
  withheld_reasons?: Record<string, string>;
  sensitivity_titles?: string[];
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

/** Without an allowed_roles restriction, every role may hold the domain. */
export interface GrantableSensitivity {
  id: string;
  title?: string;
  description?: string;
  allowed_roles?: readonly Role[];
}

export interface LiveGovernanceInfo {
  health?: { metrics: number; views: number; assertions: number; quarantined: number };
  /** Only administrators receive the grant vocabulary. */
  grantable_sensitivities: GrantableSensitivity[];
  sensitivity_domain_meta?: GovernancePolicy["sensitivity_domains"];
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
  user_name?: string;
  user_email?: string;
  id: number;
  user_id: string;
  action: string;
  /** Surface the action arrived through; absent for entries recorded before channels existed. */
  channel?: "mcp" | "agent" | "web";
  /** The board or view the action changed. */
  target_id?: string;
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
  by_user: (AuditCounts & { user_id: string; user_name?: string; user_email?: string })[];
  by_action: (AuditCounts & { action: string })[];
  error_groups: { action: string; error_code: string | null; count: number; last_seen: string }[];
  recent: AuditLogEntry[];
  recent_total: number;
}

/** The newest audit entries of a scope for export; `truncated` when the scope holds more. */
export interface KernelAuditExport {
  entries: AuditLogEntry[];
  total: number;
  truncated: boolean;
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
  revision: number;
  id: string;
  title: string;
  description?: string;
  preset: BoardPreset;
  visibility: BoardVisibility;
  owner: "self" | "shared";
  archived: boolean;
  tile_count: number;
  composition?: { id: string; kind: "markdown" | "artifact"; layout: TileLayout }[];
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
  comparison: QueryComparison;
}

export interface TileUpgrade {
  tile_id: string;
  artifact: ArtifactView;
  payload: CrystalBoxPayload;
  resolved_pins: ResolvedPins;
}

/** Upgrading every drifted tile of a board; `skipped` counts drifted tiles left on their pins. */
export interface BoardBatchUpgrade {
  tiles: TileUpgrade[];
  failures: { tile_id: string; title: string; message: string }[];
  summary: { drifted: number; upgraded: number; copied: number; skipped: number };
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
  | { run_id: string; unavailable: false; stale_publication?: boolean; payload: CrystalBoxPayload }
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

export type SaveIntent = "live" | "snapshot" | "custom";
export type RelativeClockSpec = NonNullable<ClockPin["relative"]>;
const snapshotPins = { logic_mode: "pinned", vintage_mode: "pinned", clock_mode: "fixed" } as const;
export type ArtifactPinModes = {
  logic_pin: Pick<LogicPin, "mode">;
  vintage_pin: Pick<VintagePin, "mode">;
  clock_pin: Pick<ClockPin, "mode">;
};
export function isArtifactFullyLocked(artifact: ArtifactPinModes) {
  return (
    artifact.logic_pin.mode === snapshotPins.logic_mode &&
    artifact.vintage_pin.mode === snapshotPins.vintage_mode &&
    artifact.clock_pin.mode === snapshotPins.clock_mode
  );
}

export function pinsForIntent(
  intent: Exclude<SaveIntent, "custom">,
  trustBadge: TrustBadge,
  relative: RelativeClockSpec = { kind: "latest" },
) {
  return intent === "snapshot"
    ? snapshotPins
    : ({
        logic_mode: trustBadge === "certified" ? "follow" : "pinned",
        vintage_mode: "latest",
        clock_mode: "relative",
        relative_clock: relative,
      } as const);
}

export function classifyPinIntent(
  pins: {
    logic_mode: LogicPin["mode"];
    vintage_mode: VintagePin["mode"];
    clock_mode: ResolvedPins["clock"]["mode"];
  },
  trustBadge: TrustBadge,
): SaveIntent {
  for (const intent of ["live", "snapshot"] as const) {
    const preset = pinsForIntent(intent, trustBadge);
    if (
      pins.logic_mode === preset.logic_mode &&
      pins.vintage_mode === preset.vintage_mode &&
      pins.clock_mode === preset.clock_mode
    )
      return intent;
  }
  return "custom";
}

export interface CrystalDimensionOption {
  key: string;
  title: string;
  ordered_values?: readonly string[];
}
function isGroupableColumn(source: WorkspaceSource, col: WorkspaceColumn): boolean {
  if (col.identity) return false;
  if (col.name === source.time_column) return false;
  if (col.scalar !== "string" && col.scalar !== "boolean") return false;
  if (col.hidden || col.groupable === false) return false;
  if (source.privacy_tier === "strict_anonymous") {
    return Boolean(source.safe_slice_dimensions?.includes(col.name));
  }
  return true;
}

/** Non-survival source IDs read by a card run. */
export function cardSourceIds(
  payload: Pick<CrystalBoxPayload, "effective_watermarks">,
  sources: readonly WorkspaceSource[],
): string[] {
  const byId = new Map(sources.map((s) => [s.id, s]));
  return Object.keys(payload.effective_watermarks).filter(
    (id) => byId.get(id)?.role !== "entity_survival",
  );
}

/**
 * Common Chinese grouping/filtering dimensions supported by every non-survival source of a card.
 * Respects `strict_anonymous` safe_slice_dimensions and viewer withheld columns.
 */
export function dimensionsForCard(
  payload: Pick<CrystalBoxPayload, "effective_watermarks" | "columns">,
  sources: readonly WorkspaceSource[],
): CrystalDimensionOption[] {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const ids = cardSourceIds(payload, sources);
  if (sources.length && ids.some((id) => !byId.has(id))) return [];
  const activeSources = ids
    .map((id) => byId.get(id))
    .filter((s): s is WorkspaceSource => s !== undefined);
  if (activeSources.length === 0) {
    return payload.columns
      .filter((c) => c.role === "dimension")
      .map((c) => ({
        key: c.key,
        title: c.title,
        ...(c.ordered_values && { ordered_values: c.ordered_values }),
      }));
  }

  let shared: Map<string, CrystalDimensionOption> | null = null;
  for (const source of activeSources) {
    const next = new Map<string, CrystalDimensionOption>();
    for (const col of source.columns) {
      if (!isGroupableColumn(source, col)) continue;
      if (shared && !shared.has(col.name)) continue;
      const existing = shared?.get(col.name);
      next.set(col.name, {
        key: col.name,
        title: existing?.title ?? col.title,
        ...(existing?.ordered_values
          ? { ordered_values: existing.ordered_values }
          : col.ordered_values
            ? { ordered_values: col.ordered_values }
            : {}),
      });
    }
    shared = next;
  }

  const priority = new Map(activeSources[0]!.columns.map((c) => [c.name, c.display_order]));
  return [...(shared?.values() ?? [])].toSorted((a, b) => {
    const pa = priority.get(a.key) ?? 100;
    const pb = priority.get(b.key) ?? 100;
    if (pa !== pb) return pa - pb;
    return a.title.localeCompare(b.title, "zh-CN");
  });
}
