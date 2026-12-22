import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useCallback, useMemo } from "react";
import { isUnitsTab, type UnitsNavigation, UnitsPage, type UnitsTab } from "#/features/units";
import {
  artifactsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";

type UnitsSearch = { term?: string; tab?: UnitsTab };

export const Route = createFileRoute("/_app/units")({
  validateSearch: (search: Record<string, unknown>): UnitsSearch =>
    isUnitsTab(search.tab) && search.tab !== "certified"
      ? {
          tab: search.tab,
          ...(search.tab === "terms" && typeof search.term === "string" && { term: search.term }),
        }
      : {},
  loaderDeps: ({ search }) => ({ tab: search.tab ?? ("certified" as const) }),
  loader: async ({ context: { queryClient }, deps }) => {
    if (deps.tab === "artifacts") await queryClient.prefetchQuery(artifactsQueryOptions);
    else if (deps.tab === "sources") await queryClient.prefetchQuery(workspaceQueryOptions);
    else if (deps.tab === "personal") {
      await Promise.all([
        queryClient.prefetchQuery(personalMetricsQueryOptions),
        queryClient.prefetchQuery(certifiedUnitsQueryOptions),
      ]);
    } else if (deps.tab === "terms") {
      await Promise.all([
        queryClient.prefetchQuery(visibleTermsQueryOptions),
        queryClient.prefetchQuery(certifiedUnitsQueryOptions),
        queryClient.prefetchQuery(workspaceQueryOptions),
      ]);
    } else if (deps.tab === "views") {
      await Promise.all([
        queryClient.prefetchQuery(officialViewsQueryOptions),
        queryClient.prefetchQuery(certifiedUnitsQueryOptions),
        queryClient.prefetchQuery(workspaceQueryOptions),
      ]);
    } else {
      await Promise.all([
        queryClient.prefetchQuery(certifiedUnitsQueryOptions),
        queryClient.prefetchQuery(workspaceQueryOptions),
      ]);
    }
  },
  head: () => ({ meta: [{ title: "指标字典 · PA 人员分析" }] }),
  component: UnitsRoute,
});

function UnitsRoute(): ReactElement {
  const { tab, term } = Route.useSearch();
  const navigate = useNavigate();
  const navigation = useMemo<UnitsNavigation>(
    () => ({
      runUnit: (unit) => void navigate({ to: "/studio", search: { unit } }),
      runView: (view) => void navigate({ to: "/studio", search: { view } }),
      composeMetrics: (unitIds) =>
        void navigate({ to: "/studio", search: { metrics: unitIds.join(",") } }),
      forkUnit: (fork) => void navigate({ to: "/studio", search: { fork } }),
      openArtifact: (artifact) => void navigate({ to: "/studio", search: { artifact } }),
      openBoard: (boardId) =>
        void navigate({ to: "/boards/$boardId", params: { boardId }, search: {} }),
    }),
    [navigate],
  );
  const openTab = useCallback(
    (next: UnitsTab) =>
      void navigate({ to: "/units", search: next === "certified" ? {} : { tab: next } }),
    [navigate],
  );
  return (
    <UnitsPage term={term} navigation={navigation} onTabChange={openTab} tab={tab ?? "certified"} />
  );
}
