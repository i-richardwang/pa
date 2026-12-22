import type { CrystalBoxPayload, RelativeClockSpec } from "@pa/kernel/protocol";
import {
  type ArtifactView,
  classifyPinIntent,
  pinnedLogic,
  pinnedStatus,
  pinsForIntent,
  type SaveIntent,
  TILE_ROWS,
} from "@pa/server/console-protocol";
import { matches } from "./catalog";

export type PinForm = {
  title: string;
  description: string;
  visibility: "private" | "shared";
  logic_mode: "pinned" | "follow";
  vintage_mode: "pinned" | "latest";
  clock_mode: "fixed" | "relative";
  relative: RelativeClockSpec;
};

export const PIN_LABELS = {
  logic: { pinned: "锁定当前逻辑版本", follow: "跟随官方指标升级" },
  vintage: { pinned: "锁定当前数据发布", latest: "始终读取最新发布" },
  clock: { fixed: "固定观察时点", relative: "相对时点滚动" },
} as const;

export function defaultRelativeClock(payload: CrystalBoxPayload): PinForm["relative"] {
  const points = payload.meta?.clock_points?.length ?? 0;
  if (payload.clock.kind === "range" && points >= 2) {
    const count = Math.min(Math.max(points, 2), 24);
    return { kind: "trailing", count, unit: "month" };
  }
  return { kind: "latest" };
}

function pinPreset(payload: CrystalBoxPayload, intent: Exclude<SaveIntent, "custom">) {
  const relative = defaultRelativeClock(payload);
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

export function suggestTileSize(payload: CrystalBoxPayload): { w: number; h: number } {
  const scalar = payload.rows.length === 1 && payload.columns.every((c) => c.role === "measure");
  if (scalar) return { w: 4, h: TILE_ROWS.compact };
  const dimensions = payload.columns.filter((c) => c.role === "dimension").length;
  const measures = payload.columns.filter((c) => c.role === "measure").length;
  if (dimensions >= 2 || measures >= 4 || payload.columns.length >= 6)
    return { w: 12, h: TILE_ROWS.standard };
  return { w: 6, h: TILE_ROWS.standard };
}

export function defaultPinForm(payload: CrystalBoxPayload): PinForm {
  return {
    title: payload.title,
    description: "",
    visibility: "private",
    ...pinPreset(payload, "live"),
  };
}

export function saveArtifactInput(runId: string, form: PinForm) {
  return {
    run_id: runId,
    title: form.title.trim() || undefined,
    ...(form.description.trim() && { description: form.description.trim() }),
    visibility: form.visibility,
    logic_mode: form.logic_mode,
    vintage_mode: form.vintage_mode,
    clock_mode: form.clock_mode,
    ...(form.clock_mode === "relative" && { relative_clock: form.relative }),
  };
}

/** The saved view and the tile size a card takes when it is put on a board. */
export function boardPin(
  payload: CrystalBoxPayload,
  {
    title,
    visibility,
    intent,
  }: Pick<PinForm, "title" | "visibility"> & { intent: Exclude<SaveIntent, "custom"> },
) {
  const form = applySaveIntent({ ...defaultPinForm(payload), title, visibility }, intent, payload);
  return {
    artifact: saveArtifactInput(payload.run_id, form),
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
    return { label: point ? `定格快照 · ${point}` : "定格快照", tone: "success" };
  }
  if (intent === "live") {
    return { label: "动态追踪", tone: "neutral" };
  }
  return { label: "自定义规则", tone: "neutral" };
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
