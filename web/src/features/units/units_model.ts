import { resolveDimensionTitle } from "#/features/studio/dimension_catalog";
import {
  type ArtifactView,
  type CertifiedUnitView,
  classifyPinIntent,
  type OfficialViewSummary,
  type SaveIntent,
  type WorkspaceSource,
} from "@pa/server/console-protocol";
import type { ParamDef } from "@pa/kernel/protocol";

export const UNITS_TABS = [
  { value: "views", label: "官方视图" },
  { value: "certified", label: "官方指标" },
  { value: "personal", label: "我的指标" },
  { value: "artifacts", label: "已存视图" },
  { value: "terms", label: "业务术语" },
  { value: "sources", label: "数据源" },
] as const;

export type UnitsTab = (typeof UNITS_TABS)[number]["value"];

export function isUnitsTab(value: unknown): value is UnitsTab {
  return UNITS_TABS.some((tab) => tab.value === value);
}

function matches(keyword: string, ...fields: (string | undefined)[]): boolean {
  const needle = keyword.trim().toLowerCase();
  return !needle || fields.some((field) => field?.toLowerCase().includes(needle));
}

export function filterCertified(units: readonly CertifiedUnitView[], keyword: string) {
  return units.filter((unit) =>
    matches(keyword, unit.title, unit.id, unit.domain, unit.description),
  );
}

export function filterOfficialViews(views: readonly OfficialViewSummary[], keyword: string) {
  return views.filter((view) =>
    matches(keyword, view.title, view.id, view.domain, view.description),
  );
}

export function groupByDomain<T extends { domain?: string }>(
  items: readonly T[],
): { domain: string; items: T[] }[] {
  const order: string[] = [];
  const map = new Map<string, T[]>();
  for (const item of items) {
    const domain = item.domain?.trim() || "其他";
    const list = map.get(domain);
    if (list) list.push(item);
    else {
      order.push(domain);
      map.set(domain, [item]);
    }
  }
  return order.map((domain) => ({ domain, items: map.get(domain)! }));
}

export function filterArtifacts(artifacts: readonly ArtifactView[], keyword: string) {
  return artifacts.filter(
    (artifact) => !artifact.archived && matches(keyword, artifact.title, artifact.description),
  );
}

export function filterSources(sources: readonly WorkspaceSource[], keyword: string) {
  return sources.filter((source) =>
    matches(keyword, source.title, source.id, ...source.columns.map((c) => c.title)),
  );
}

/** Business-facing metric composition summary for an artifact (no pin verbs or raw hashes). */
export function artifactMetricSummary(
  artifact: Pick<ArtifactView, "logic_pin" | "view_spec">,
): string {
  const { unit_id, metrics } = artifact.logic_pin;
  if (metrics && metrics.length > 1) {
    const names = metrics.map((m) => m.title ?? m.unit_id);
    return names.length === 2
      ? `${names[0]} + ${names[1]}`
      : `${names[0]} 等 ${names.length} 项指标`;
  }
  return metrics?.[0]?.title ?? unit_id;
}

/** Reader-facing update mode badge for a saved view (hides raw publication hashes). */
export function artifactModeBadge(
  artifact: Pick<ArtifactView, "logic_pin" | "vintage_pin" | "clock_pin">,
): { label: string; tone: "neutral" | "success" } {
  const { logic_pin: logic, vintage_pin: vintage, clock_pin: clock } = artifact;
  return pinIntentBadge(
    classifyPinIntent(
      { logic_mode: logic.mode, vintage_mode: vintage.mode, clock_mode: clock.mode },
      logic.unit_status,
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

/** Compact label for an artifact's bound metric(s) without leaking synthetic view IDs. */
export function artifactLogicLabel(
  artifact: Pick<ArtifactView, "logic_pin" | "view_spec">,
): string {
  const { mode, unit_id, unit_version, metrics } = artifact.logic_pin;
  if (metrics && metrics.length > 1) {
    const names = metrics.map((m) => m.title ?? m.unit_id);
    const group =
      names.length === 2 ? `${names[0]} + ${names[1]}` : `${names[0]} 等 ${names.length} 项指标`;
    return mode === "follow" ? `跟随 ${group}` : group;
  }
  const singleTitle = metrics?.[0]?.title;
  if (singleTitle) {
    return mode === "follow" ? `跟随 ${singleTitle}` : `${singleTitle} v${unit_version}`;
  }
  return mode === "follow" ? `跟随 ${unit_id}` : `${unit_id}@${unit_version}`;
}

/** One line per pin, as the console names them. */
export function pinSummary(artifact: ArtifactView): string {
  const logic = artifactLogicLabel(artifact);
  const vintage =
    artifact.vintage_pin.mode === "latest" ? "最新数据" : artifact.vintage_pin.publication_version;
  const clock =
    artifact.clock_pin.mode === "relative"
      ? "相对时点"
      : (artifact.clock_pin.resolved_points.at(-1) ?? "固定时点");
  return [logic, vintage, clock].join(" · ");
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

export type UnitsNavigation = {
  runUnit: (unitId: string) => void;
  runView: (viewId: string) => void;
  composeMetrics: (unitIds: string[]) => void;
  forkUnit: (unitId: string) => void;
  openArtifact: (artifactId: string) => void;
  openBoard: (boardId: string) => void;
};

export function formatParamDefault(
  param: ParamDef,
  sources: readonly WorkspaceSource[],
  value: unknown = param.default,
): string {
  if (value === undefined) return "必填";
  if (value === null) return "空";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (Array.isArray(value)) {
    if (value.length === 0) return "整体";
    if (param.type === "dimensions") {
      return value.map((v) => resolveDimensionTitle(String(v), sources)).join(" × ");
    }
    return value.join("、");
  }
  return String(value);
}

export function formatParamSummary(param: ParamDef, sources: readonly WorkspaceSource[]): string {
  return param.default !== undefined
    ? `${param.title}：${formatParamDefault(param, sources)}`
    : param.title;
}
