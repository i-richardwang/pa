import type { QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import type { UnitsNavigation, UnitsTab } from "#/features/units";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";

export async function prefetchCatalog(
  client: QueryClient,
  tab: UnitsTab,
  linkedTerm?: string,
): Promise<void> {
  const units = () => client.prefetchQuery(certifiedUnitsQueryOptions);
  const sources = () => client.prefetchQuery(workspaceQueryOptions);
  const reads: Record<UnitsTab, () => Promise<void>[]> = {
    views: () => [client.prefetchQuery(officialViewsQueryOptions), units(), sources()],
    certified: () => [units(), sources()],
    personal: () => [client.prefetchQuery(personalMetricsQueryOptions), units()],
    artifacts: () => [client.prefetchQuery(artifactsQueryOptions)],
    terms: () => [client.prefetchQuery(visibleTermsQueryOptions), units(), sources()],
    sources: () => [sources()],
  };
  const loaded = Promise.all(reads[tab]());
  if (typeof document === "undefined" || linkedTerm) await loaded;
}

export function useCatalogNavigation(): UnitsNavigation {
  const navigate = useNavigate();
  return useMemo<UnitsNavigation>(
    () => ({
      runUnit: (unit) => void navigate({ to: "/studio", search: { unit } }),
      runView: (view) => void navigate({ to: "/studio", search: { view } }),
      composeMetrics: (unitIds) =>
        void navigate({ to: "/studio", search: { metrics: unitIds.join(",") } }),
      forkUnit: (unit, version) =>
        void navigate({
          to: "/studio",
          search: { fork: version === undefined ? unit : `${unit}@${version}` },
        }),
      openArtifact: (artifact) => void navigate({ to: "/studio", search: { artifact } }),
      openStudio: () => void navigate({ to: "/studio", search: {} }),
      openBoard: (boardId) =>
        void navigate({ to: "/boards/$boardId", params: { boardId }, search: {} }),
    }),
    [navigate],
  );
}
