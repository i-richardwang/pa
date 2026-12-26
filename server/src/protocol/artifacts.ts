import {
  type ClockBinding,
  type ClockSpec,
  type CrystalBoxPayload,
  isSyntheticViewId,
  type MetricChange,
  pointToDate,
  pointToStartDate,
  type RelativeClockSpec,
  type TrustBadge,
  type ViewMetricRef,
  type ViewSpec,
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
  /** One pin per metric of the view, in the view's order. */
  metrics: MetricPin[];
  /** Closure digest when the artifact was saved; drift compares it with today's. */
  logic_digest: string;
}

/** The trust of pinned logic as a whole: that of its least trusted metric. */
export function pinnedStatus(pins: readonly Pick<MetricPin, "status">[]): TrustBadge {
  if (pins.some((m) => m.status === "draft")) return "draft";
  return pins.some((m) => m.status === "derived") ? "derived" : "certified";
}

/**
 * How displays and audits name the logic `pins` hold for `view`: its one metric, a named view's own
 * id, or its metrics joined.
 */
export function pinnedLogic(
  pins: readonly Pick<ViewMetricRef, "unit_id" | "version">[],
  view: Pick<ViewSpec, "id">,
): { unit_id: string; unit_version: string } {
  const unit_id =
    pins.length === 1
      ? pins[0]!.unit_id
      : isSyntheticViewId(view.id)
        ? pins.map((m) => m.unit_id).join("+")
        : view.id;
  return { unit_id, unit_version: pins.map((m) => m.version).join("+") };
}

/** The same for the metrics a view names itself, as a run binds their versions. */
export const viewLogic = (view: ViewSpec) => pinnedLogic(view.metrics, view);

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
        /** Each metric of the view whose version moved, the pinned one as the base. */
        diffs: MetricChange[];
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

/** How each of the three pins of a saved view follows what it was saved from. */
export interface PinModes {
  logic_mode: LogicPin["mode"];
  vintage_mode: VintagePin["mode"];
  clock_mode: ClockPin["mode"];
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

const monthOrdinal = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));

/**
 * The moving window a live view of a card shows: a trend keeps the span it covers, in months or in
 * the same month of successive years. Periods without a regular step have no window to move.
 */
export function relativeClockOf({ meta }: Pick<CrystalBoxPayload, "meta">): RelativeClockSpec {
  const points = meta.clock_points;
  const ends = points.map((p) => monthOrdinal(pointToDate(p)));
  const steps = new Set(ends.slice(1).map((end, i) => end - ends[i]!));
  if (steps.size === 1 && steps.has(12))
    return { kind: "trailing", count: Math.min(points.length, 10), unit: "year" };
  if (!steps.size || [...steps].some((step) => step > 3)) return { kind: "latest" };
  const span = ends.at(-1)! - monthOrdinal(pointToStartDate(points[0]!)) + 1;
  return { kind: "trailing", count: Math.min(span, 60), unit: "month" };
}

export const canFollowLogic = (trustBadge: TrustBadge) => trustBadge === "certified";

export function pinsForIntent(
  intent: Exclude<SaveIntent, "custom">,
  trustBadge: TrustBadge,
  relative: RelativeClockSpec = { kind: "latest" },
) {
  return intent === "snapshot"
    ? snapshotPins
    : ({
        logic_mode: canFollowLogic(trustBadge) ? "follow" : "pinned",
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
