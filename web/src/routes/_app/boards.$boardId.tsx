import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import {
  BoardPage,
  type BoardSearchParams,
  buildBoardHref,
  validateBoardSearch,
} from "#/features/boards";
import { boardQueryOptions, catalogQueryOptions } from "#/queries";

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    mainSurface?: "canvas";
  }
}

export const Route = createFileRoute("/_app/boards/$boardId")({
  staticData: { mainSurface: "canvas" },
  validateSearch: (search: Record<string, unknown>): BoardSearchParams =>
    validateBoardSearch(search),
  loader: async ({ context, params }) => {
    const tasks: Promise<unknown>[] = [context.queryClient.prefetchQuery(catalogQueryOptions)];
    if (params.boardId) {
      tasks.push(context.queryClient.prefetchQuery(boardQueryOptions(params.boardId)));
    }
    await Promise.all(tasks);
  },
  head: () => ({
    meta: [{ title: "看板详情 · PA 人员分析" }],
  }),
  component: BoardDetailRoute,
});

function BoardDetailRoute(): ReactElement {
  const { boardId } = Route.useParams();
  const search = Route.useSearch();
  const router = useRouter();

  return (
    <BoardPage
      boardId={boardId}
      onSearchChange={(nextSearch) => {
        void router.navigate({
          href: buildBoardHref(boardId, nextSearch),
          replace: true,
        });
      }}
      search={search}
    />
  );
}
