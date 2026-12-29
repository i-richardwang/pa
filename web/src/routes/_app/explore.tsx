import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, type ReactElement } from "react";
import { ExplorePage, exploreTarget, validateExploreSearch } from "#/features/explore";
import { artifactsQueryOptions, officialViewsQueryOptions } from "#/queries";

export const Route = createFileRoute("/_app/explore")({
  validateSearch: validateExploreSearch,
  loaderDeps: ({ search }) => {
    const valid = validateExploreSearch(search);
    return { list: !exploreTarget(valid), saved: valid.tab === "saved" };
  },
  loader: async ({ context, deps }) => {
    if (!deps.list) return;
    if (deps.saved) await context.queryClient.prefetchQuery(artifactsQueryOptions);
    else await context.queryClient.prefetchQuery(officialViewsQueryOptions);
  },
  head: () => ({ meta: [{ title: "探索 · PA 人员分析" }] }),
  component: ExploreRoute,
});

function ExploreRoute(): ReactElement {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const returnTab = useRouterState({
    select: (state) => state.resolvedLocation?.state.exploreTab ?? state.location.state.exploreTab,
  });
  const origin = useRouterState({ select: (state) => state.location.state.exploreOrigin });
  const boardList = useRouterState({ select: (state) => state.location.state.boardList });
  const fromSaved = !exploreTarget(search) && search.tab === "saved";
  return (
    <ExplorePage
      origin={origin}
      onNavigate={useCallback(
        (href) =>
          void navigate({
            href,
            ...(origin?.label === "上页" &&
              href === origin.href && { state: { restoreDock: true } }),
            ...(origin?.label === "看板" && href === origin.href && { state: { boardList } }),
            ...(fromSaved && href.startsWith("/explore?") && { state: { exploreTab: "saved" } }),
          }),
        [navigate, fromSaved, origin, boardList],
      )}
      onSearchChange={useCallback(
        (next, replace) =>
          void navigate({
            to: "/explore",
            search: next,
            replace,
            ...(exploreTarget(next) && {
              state: {
                exploreTab: fromSaved ? "saved" : returnTab,
                exploreOrigin: origin,
                boardList,
              },
            }),
          }),
        [navigate, fromSaved, returnTab, origin, boardList],
      )}
      returnTab={returnTab}
      search={search}
    />
  );
}
