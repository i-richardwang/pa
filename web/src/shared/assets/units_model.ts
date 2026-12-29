import { referenceVersion } from "@pa/kernel/protocol";
import { defaultStringifySearch } from "@tanstack/react-router";
import {
  type ArtifactView,
  type MetricInspection,
  pinnedLogic,
  type WorkspaceSource,
} from "@pa/server/console-protocol";
import { matches } from "#/shared/catalog";
import { artifactMetricSummary } from "#/shared/saved_view";

export const UNITS_TABS = [
  { value: "certified", label: "官方指标" },
  { value: "personal", label: "我的指标" },
  { value: "terms", label: "业务术语" },
  { value: "sources", label: "数据源" },
] as const;

export type UnitsTab = (typeof UNITS_TABS)[number]["value"];

export function isUnitsTab(value: unknown): value is UnitsTab {
  return UNITS_TABS.some((tab) => tab.value === value);
}

export function filterSources(sources: readonly WorkspaceSource[], keyword: string) {
  return sources.filter((source) =>
    matches(
      keyword,
      source.title,
      source.id,
      source.description,
      ...source.columns.map((c) => c.title),
    ),
  );
}

/** Compact label for an artifact's bound metric(s) without leaking synthetic view IDs. */
export function artifactLogicLabel(
  artifact: Pick<ArtifactView, "logic_pin" | "view_spec" | "drift">,
): string {
  const { mode, metrics } = artifact.logic_pin;
  const summary = artifactMetricSummary(artifact);
  if (mode === "follow") return `跟随 ${summary}`;
  if (metrics.length > 1) return summary;
  const { unit_version } = pinnedLogic(metrics, artifact.view_spec);
  const current = "logic" in artifact.drift ? artifact.drift.logic.latest_version : undefined;
  return [summary, referenceVersion(unit_version, current)].filter(Boolean).join(" ");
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

/** One thing the details panel can show; a metric of no given version is the current one. */
export type AssetPage = { id: string; title: string } & (
  | { kind: "metric"; version?: string }
  | { kind: "view" | "source" | "term" }
);

/** Two versions of a metric are two pages: each says what it computed then. */
export const pageKey = (page: AssetPage): string =>
  page.kind === "metric" ? metricKey(page.id, page.version) : `${page.kind}:${page.id}`;
export const metricKey = (id: string, version: string | undefined): string =>
  `metric:${id}${version === undefined ? "" : `@${version}`}`;

type MetricLocation = Pick<MetricInspection["metric"], "id" | "version" | "space">;

export function metricSearch({ id, version, space }: MetricLocation) {
  return { metric: id, version, tab: space === "personal" ? "personal" : undefined };
}

export type UnitsNavigation = {
  runUnit: (metric: MetricLocation) => void;
  runView: (viewId: string) => void;

  openArtifact: (artifactId: string) => void;
  openBoard: (boardId: string) => void;
};

/** Stands for a metric the caller may not see, or that is gone. */
export const UNSEEN_METRIC_TITLE = "已不可见的指标";

export function catalogNavigation(
  navigate: (href: string, origin?: { kind: "metric"; href: string }) => void,
): UnitsNavigation {
  const explore = (search: Record<string, string>) => `/explore${defaultStringifySearch(search)}`;
  return {
    // Explore runs the latest definition. The way back names the exact version being read.
    runUnit: (metric) =>
      navigate(explore({ unit: metric.id }), {
        kind: "metric",
        href: `/units${defaultStringifySearch(metricSearch(metric))}`,
      }),
    runView: (view) => navigate(explore({ view })),
    openArtifact: (artifact) => navigate(explore({ artifact })),
    openBoard: (id) => navigate(`/boards/${encodeURIComponent(id)}`),
  };
}
