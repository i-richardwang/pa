import { type ArtifactView, pinnedLogic, type WorkspaceSource } from "@pa/server/console-protocol";
import type { ParamDef } from "@pa/kernel/protocol";
import { matches, resolveDimensionTitle } from "#/shared/catalog";
import { artifactMetricSummary } from "#/shared/saved_view";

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

export function filterSources(sources: readonly WorkspaceSource[], keyword: string) {
  return sources.filter((source) =>
    matches(keyword, source.title, source.id, ...source.columns.map((c) => c.title)),
  );
}

/** Compact label for an artifact's bound metric(s) without leaking synthetic view IDs. */
export function artifactLogicLabel(
  artifact: Pick<ArtifactView, "logic_pin" | "view_spec">,
): string {
  const { mode, metrics } = artifact.logic_pin;
  const summary = artifactMetricSummary(artifact);
  if (mode === "follow") return `跟随 ${summary}`;
  if (metrics.length > 1) return summary;
  const { unit_id, unit_version } = pinnedLogic(metrics, artifact.view_spec);
  return metrics[0]?.title ? `${summary} v${unit_version}` : `${unit_id}@${unit_version}`;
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
