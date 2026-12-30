import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { isUnitsTab, UnitsPage, type UnitsTab } from "#/features/units";
import { pageTitle } from "#/lib/page_title";
import { continueVisit } from "#/shared/visit_history";
import { prefetchCatalog, useCatalogNavigation } from "./-catalog";

export const Route = createFileRoute("/_app/units")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: UnitsTab; term?: string; metric?: string; version?: string } => ({
    metric: typeof search.metric === "string" ? search.metric : undefined,
    version: typeof search.version === "string" ? search.version : undefined,
    tab: isUnitsTab(search.tab) ? search.tab : undefined,
    term: typeof search.term === "string" ? search.term : undefined,
  }),
  beforeLoad: ({ search: { tab, term } }) => {
    if (tab === "terms") throw redirect({ to: "/terms", search: { term }, replace: true });
    if (tab === "sources") throw redirect({ to: "/sources", replace: true });
  },
  loaderDeps: ({ search }) => ({ personal: search.tab === "personal" }),
  loader: ({ context, deps }) =>
    prefetchCatalog(context.queryClient, deps.personal ? "personal" : "certified"),
  head: () => ({ meta: [{ title: pageTitle("指标字典") }] }),
  component: UnitsRoute,
});

function UnitsRoute() {
  const { tab, metric, version } = Route.useSearch();
  const navigate = useNavigate();
  const openTab = useCallback(
    (next: UnitsTab) =>
      void navigate({
        to: "/units",
        state: continueVisit,
        search: { tab: next === "personal" ? next : undefined, term: undefined },
      }),
    [navigate],
  );
  return (
    <UnitsPage
      tab={tab === "personal" ? tab : "certified"}
      linked={
        metric
          ? {
              id: metric,
              version,
              close: () =>
                void navigate({
                  to: "/units",
                  search: { tab },
                  replace: true,
                  state: continueVisit,
                }),
            }
          : undefined
      }
      navigation={useCatalogNavigation()}
      onTabChange={openTab}
    />
  );
}
