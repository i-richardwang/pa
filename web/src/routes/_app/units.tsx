import type { QueryClient } from "@tanstack/react-query";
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
  // 路由器把原始查询参数合并回校验结果，无效值须显式置空才不会漏到页面。
  validateSearch: (search: Record<string, unknown>): UnitsSearch => {
    const tab = isUnitsTab(search.tab) && search.tab !== "certified" ? search.tab : undefined;
    return {
      tab,
      term: tab === "terms" && typeof search.term === "string" ? search.term : undefined,
    };
  },
  loaderDeps: ({ search }) => ({ tab: search.tab ?? ("certified" as const), term: search.term }),
  loader: async ({ context: { queryClient }, deps }) => {
    const loaded = prefetchTab(queryClient, deps.tab);
    // In the browser a tab opens at once and shows its own progress; the server sends it filled in,
    // and the page of a term needs the term's name for its title.
    if (typeof document === "undefined" || deps.term) await loaded;
    const terms = deps.term && queryClient.getQueryData(visibleTermsQueryOptions.queryKey);
    return { term: terms ? terms.find((term) => term.id === deps.term)?.name : undefined };
  },
  head: ({ loaderData }) => ({
    meta: [{ title: [loaderData?.term, "指标字典", "PA 人员分析"].filter(Boolean).join(" · ") }],
  }),
  component: UnitsRoute,
});

/** Asks for everything the list of a tab and the details behind it read. */
async function prefetchTab(client: QueryClient, tab: UnitsTab): Promise<void> {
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
  await Promise.all(reads[tab]());
}

function UnitsRoute(): ReactElement {
  const { tab, term } = Route.useSearch();
  const navigate = useNavigate();
  const navigation = useMemo<UnitsNavigation>(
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
  const openTab = useCallback(
    (next: UnitsTab) =>
      void navigate({ to: "/units", search: next === "certified" ? {} : { tab: next } }),
    [navigate],
  );
  return (
    <UnitsPage term={term} navigation={navigation} onTabChange={openTab} tab={tab ?? "certified"} />
  );
}
