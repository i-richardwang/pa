import {
  clockSummary,
  type CrystalBoxPayload,
  type RelativeClockSpec,
  type ViewPresentation,
} from "@pa/kernel/protocol";
import {
  type ArtifactView,
  classifyPinIntent,
  pinnedLogic,
  pinnedStatus,
  pinsForIntent,
  relativeClockOf,
  type SaveIntent,
  suggestTileSize,
} from "@pa/server/console-protocol";
import type { SaveTarget } from "@pa/result-view";
import { formatExactTime } from "#/lib/format_time";
import { matches } from "./catalog";

export type PinForm = {
  title: string;
  description?: string;
  visibility: "private" | "shared";
  logic_mode: "pinned" | "follow";
  vintage_mode: "pinned" | "latest";
  clock_mode: "fixed" | "relative";
  relative: RelativeClockSpec;
};

export const PIN_LABELS = {
  logic: { pinned: "固定为现在的口径", follow: "跟随官方口径" },
  vintage: { pinned: "固定为现在的数据", latest: "始终用最新数据" },
  clock: { fixed: "固定为现在的月份", relative: "随数据往后推" },
} as const;

function pinPreset(payload: CrystalBoxPayload, intent: Exclude<SaveIntent, "custom">) {
  const relative = relativeClockOf(payload);
  const { logic_mode, vintage_mode, clock_mode } = pinsForIntent(
    intent,
    payload.trust_badge,
    relative,
  );
  return { logic_mode, vintage_mode, clock_mode, relative };
}
export function applySaveIntent(
  form: PinForm,
  intent: Exclude<SaveIntent, "custom">,
  payload: CrystalBoxPayload,
): PinForm {
  return { ...form, ...pinPreset(payload, intent) };
}

export function defaultPinForm(payload: CrystalBoxPayload): PinForm {
  return {
    title: payload.title,
    description: payload.view_spec.description,
    visibility: "private",
    ...pinPreset(payload, "live"),
  };
}

export function hasDiagnosticComparison(
  payload: Pick<CrystalBoxPayload, "comparison" | "view_spec">,
): boolean {
  return Boolean(payload.comparison && !payload.view_spec.compare_to);
}

export function saveArtifactInput(
  runId: string,
  form: PinForm,
  presentation?: ViewPresentation,
  options?: { dropComparison?: boolean },
) {
  return {
    run_id: runId,
    title: form.title.trim() || undefined,
    ...(form.description !== undefined && { description: form.description.trim() }),
    visibility: form.visibility,
    logic_mode: form.logic_mode,
    vintage_mode: form.vintage_mode,
    clock_mode: form.clock_mode,
    ...(form.clock_mode === "relative" && { relative_clock: form.relative }),
    ...(presentation && { presentation }),
    ...(options?.dropComparison && { drop_comparison: true as const }),
  };
}

export function saveTargetForPins(
  payload: CrystalBoxPayload,
  pins: Pick<PinForm, "logic_mode" | "vintage_mode" | "clock_mode" | "relative">,
): SaveTarget {
  const isSnapshot =
    pins.logic_mode === "pinned" && pins.vintage_mode === "pinned" && pins.clock_mode === "fixed";
  if (isSnapshot) return { kind: "source" };
  const targetMultiClock =
    pins.clock_mode === "relative"
      ? pins.relative.kind === "trailing" && pins.relative.count > 1
      : payload.meta.clock_points.length > 1;
  return { kind: "rebind", clock: targetMultiClock ? "multi" : "single" };
}

/** Final pin form used when pinning a card onto a board (shared by planning & submission). */
export function boardPinForm(
  payload: CrystalBoxPayload,
  {
    title,
    visibility,
    intent,
  }: Pick<PinForm, "title" | "visibility"> & { intent: Exclude<SaveIntent, "custom"> },
): PinForm {
  return applySaveIntent({ ...defaultPinForm(payload), title, visibility }, intent, payload);
}

/** The saved view and the tile size a card takes when it is put on a board. */
export function boardPin(
  payload: CrystalBoxPayload,
  {
    title,
    visibility,
    intent,
    presentation,
  }: Pick<PinForm, "title" | "visibility"> & {
    intent: Exclude<SaveIntent, "custom">;
    presentation?: ViewPresentation;
  },
) {
  const form = boardPinForm(payload, { title, visibility, intent });
  return {
    artifact: saveArtifactInput(payload.run_id, form, presentation),
    size: suggestTileSize(payload),
  };
}

/** The live saved views whose title, description or metric contains the keyword. */
export function filterArtifacts(artifacts: readonly ArtifactView[], keyword: string) {
  return artifacts.filter(
    (artifact) =>
      !artifact.archived &&
      matches(
        keyword,
        artifact.title,
        artifact.description,
        pinnedLogic(artifact.logic_pin.metrics, artifact.view_spec).unit_id,
      ),
  );
}

/** Business-facing metric composition summary for an artifact (no pin verbs or raw hashes). */
export function artifactMetricSummary(
  artifact: Pick<ArtifactView, "logic_pin" | "view_spec">,
): string {
  const { metrics } = artifact.logic_pin;
  if (metrics.length > 1) {
    const names = metrics.map((m) => m.title ?? m.unit_id);
    return names.length === 2
      ? `${names[0]} + ${names[1]}`
      : `${names[0]} 等 ${names.length} 项指标`;
  }
  return metrics[0]?.title ?? pinnedLogic(metrics, artifact.view_spec).unit_id;
}

/** Choose the shortest useful distinction before filtering, so search never renumbers a view. */
export function savedViewContexts(artifacts: readonly ArtifactView[]) {
  const groups = new Map<string, ArtifactView[]>();
  for (const view of artifacts) {
    if (view.archived) continue;
    const group = groups.get(view.title);
    if (group) group.push(view);
    else groups.set(view.title, [view]);
  }
  const contexts = new Map<string, string>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const columns = [
      (v: ArtifactView) => v.description?.trim(),
      (v: ArtifactView) =>
        v.logic_pin.metrics
          .map((m) => m.title)
          .filter(Boolean)
          .join(" + "),
      (v: ArtifactView) => {
        const pin = v.clock_pin;
        return clockSummary(
          pin.mode === "fixed" && pin.resolved_points.length
            ? { kind: "series", points: pin.resolved_points }
            : pin.clock_spec,
          pin.resolved_points,
        );
      },
      (v: ArtifactView) => (v.owner === "self" ? "我创建的" : "他人共享"),
      (v: ArtifactView) => `更新于 ${formatExactTime(v.updated_at)}`,
    ];
    for (const field of columns) {
      const labels = group.map(field);
      if (
        !labels.every((label) => label && label !== group[0]!.title) ||
        new Set(labels).size !== group.length
      )
        continue;
      for (const [i, view] of group.entries()) contexts.set(view.id, labels[i]!);
      break;
    }
    if (!contexts.has(group[0]!.id)) {
      for (const [i, view] of group.entries()) contexts.set(view.id, `第 ${i + 1} 项`);
    }
  }
  return contexts;
}

/** Reader-facing update mode badge for a saved view (hides raw publication hashes). */
export function artifactModeBadge(
  artifact: Pick<ArtifactView, "logic_pin" | "vintage_pin" | "clock_pin">,
): { label: string; tone: "neutral" | "success" } {
  const { logic_pin: logic, vintage_pin: vintage, clock_pin: clock } = artifact;
  return pinIntentBadge(
    classifyPinIntent(
      { logic_mode: logic.mode, vintage_mode: vintage.mode, clock_mode: clock.mode },
      pinnedStatus(logic.metrics),
    ),
    clock.resolved_points,
  );
}

export function pinIntentBadge(
  intent: SaveIntent,
  points: string[],
): { label: string; tone: "neutral" | "success" } {
  if (intent === "snapshot") {
    const point = points.at(-1);
    const period = point && clockSummary({ kind: "point", at: point }, []);
    return { label: period ? `固定不变 · ${period}` : "固定不变", tone: "success" };
  }
  if (intent === "live") {
    return { label: "随数据更新", tone: "neutral" };
  }
  return { label: "自定义更新", tone: "neutral" };
}

/** Whether a saved card's pins lag upstream; the clock never counts. */
export function artifactHasDrift(artifact: ArtifactView): boolean {
  const drift = artifact.drift;
  if ("status" in drift) return false;
  return (
    drift.logic.status === "drifted" ||
    drift.vintage.status === "drifted" ||
    drift.closure?.status === "drifted"
  );
}
