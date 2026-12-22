import type {
  ClockBinding,
  ClockSpec,
  RelativeClockSpec,
  TrustBadge,
  UnitDiff,
  ViewSpec,
} from "@pa/kernel/protocol";

/** Saved views: their pins, how far the pins lag their upstream, and the intents that set them. */

export interface MetricPin {
  unit_id: string;
  version: string;
  status: TrustBadge;
  title?: string;
}

export interface LogicPin {
  mode: "follow" | "pinned";
  unit_id: string;
  unit_version: string;
  unit_status: TrustBadge;
  /** One pin per metric of the view, in the view's order. */
  metrics: MetricPin[];
  params: Record<string, unknown>;
  /** Closure digest when the artifact was saved; drift compares it with today's. */
  logic_digest: string;
}

export interface VintagePin {
  mode: "latest" | "pinned";
  publication_version: string;
  effective_watermarks: Record<string, string>;
}

export interface ClockPin {
  mode: ClockBinding["mode"];
  clock_spec: ClockSpec;
  relative?: RelativeClockSpec;
  resolved_points: string[];
}

export interface ArtifactDriftReport {
  artifact_id: string;
  logic:
    | { status: "following"; unit_id: string; resolved_version: string; latest_version: string }
    | { status: "current"; unit_id: string; resolved_version: string; latest_version: string }
    | {
        status: "drifted";
        unit_id: string;
        resolved_version: string;
        latest_version: string;
        diff: UnitDiff;
      };
  vintage:
    | { status: "following" | "current"; resolved_vintage: string; current_vintage: string }
    | { status: "drifted"; resolved_vintage: string; current_vintage: string };
  /**
   * Pinned logic only: the recorded digest of the full closure (callees and source specs) against
   * today's, catching drift the root version alone cannot show.
   */
  closure?: { status: "current" | "drifted"; recorded_digest: string; current_digest: string };
  /** Clock resolution is reported for transparency and never counted as drift. */
  clock: { mode: ClockBinding["mode"]; resolved: ClockSpec };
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

export type SaveIntent = "live" | "snapshot" | "custom";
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
