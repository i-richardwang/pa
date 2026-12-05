import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { type BoardListTab, BoardsListPage, validateBoardListTab } from "#/features/boards";
import { boardsQueryOptions } from "#/queries";
import { SHELL_PATHS } from "#/ui/index";

type BoardsIndexSearch = {
  tab?: BoardListTab;
};

function validateBoardsIndexSearch(search: Record<string, unknown>): BoardsIndexSearch {
  const tab = validateBoardListTab(search.tab);
  return tab ? { tab } : {};
}

export const Route = createFileRoute("/_app/boards/")({
  validateSearch: validateBoardsIndexSearch,
  loaderDeps: ({ search }) => ({ tab: search.tab ?? ("all" as const) }),
  loader: async ({ context, deps }) => {
    await context.queryClient.prefetchQuery(boardsQueryOptions({ scope: deps.tab }));
  },
  head: () => ({
    meta: [{ title: "看板 · PA 人员分析" }],
  }),
  component: BoardsIndexRoute,
});

function BoardsIndexRoute(): ReactElement {
  const { tab } = Route.useSearch();
  const router = useRouter();

  return (
    <BoardsListPage
      onNavigateBoard={(boardId) => {
        void router.navigate({
          href: `${SHELL_PATHS.boards}/${encodeURIComponent(boardId)}`,
        });
      }}
      onTabChange={(nextTab) => {
        const href =
          nextTab === "all" ? SHELL_PATHS.boards : `${SHELL_PATHS.boards}?tab=${nextTab}`;
        void router.navigate({ href, replace: true });
      }}
      tab={tab ?? "all"}
    />
  );
}
