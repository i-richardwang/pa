import { createFileRoute, useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, type ReactElement } from "react";
import { ExplorePage, exploreTarget, validateExploreSearch } from "#/features/explore";
import { pageTitle } from "#/lib/page_title";
import { useReturnVisit } from "#/shared/visit_history";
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
  head: () => ({ meta: [{ title: pageTitle("探索") }] }),
  component: ExploreRoute,
});

const returnLabels = { board: "看板", chat: "对话", metric: "指标字典", page: "上页" };

function ExploreRoute(): ReactElement {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const returnTab = useRouterState({
    select: (state) => state.location.state.exploreTab,
  });
  const origin = useRouterState({ select: (state) => state.location.state.exploreOrigin });
  const sourceVisit = useRouterState({ select: (state) => state.location.state.sourceVisit });
  const previous = useReturnVisit(sourceVisit);
  const boardList = useRouterState({ select: (state) => state.location.state.boardList });
  const fromSaved = !exploreTarget(search) && search.tab === "saved";
  return (
    <ExplorePage
      origin={origin && { href: origin.href, label: returnLabels[origin.kind] }}
      onNavigate={useCallback(
        (href) =>
          void navigate({
            href,
            ...(href === origin?.href && {
              state: {
                ...previous,
                restoreVisit: sourceVisit,
                boardList,
                restoreCover: origin.kind === "page" && origin.fromCover,
              },
            }),
            ...(fromSaved && href.startsWith("/explore?") && { state: { exploreTab: "saved" } }),
          }),
        [navigate, fromSaved, origin, boardList, previous, sourceVisit],
      )}
      onSearchChange={useCallback(
        (next, options) =>
          void navigate({
            to: "/explore",
            search: next,
            replace: options?.replace,
            ...(exploreTarget(next) && {
              state: {
                exploreTab: fromSaved ? "saved" : returnTab,
                ...(!options?.newVisit && { exploreOrigin: origin, boardList, sourceVisit }),
              },
            }),
          }),
        [navigate, fromSaved, returnTab, origin, boardList, sourceVisit],
      )}
      returnTab={returnTab}
      search={search}
    />
  );
}
