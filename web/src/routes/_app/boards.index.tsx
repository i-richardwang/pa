import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, type ReactElement } from "react";
import {
  BOARDS_TAB_TITLE,
  type BoardScope,
  BoardsListPage,
  BoardsPending,
  isBoardScope,
} from "#/features/boards";
import { boardsQueryOptions } from "#/queries";

type BoardsIndexSearch = { create?: boolean; scope?: BoardScope };

export const Route = createFileRoute("/_app/boards/")({
  // 路由器把原始查询参数合并回校验结果，无效值须显式置空才不会漏到页面。
  validateSearch: (search: Record<string, unknown>): BoardsIndexSearch => ({
    scope: isBoardScope(search.scope) && search.scope !== "all" ? search.scope : undefined,
    create: search.create === true || undefined,
  }),
  loaderDeps: ({ search }) => ({ scope: search.scope ?? ("all" as const) }),
  loader: async ({ context, deps }) => {
    await context.queryClient.prefetchQuery(boardsQueryOptions({ scope: deps.scope }));
  },
  head: () => ({ meta: [{ title: BOARDS_TAB_TITLE }] }),
  pendingComponent: BoardsPending,
  pendingMs: 300,
  component: BoardsIndexRoute,
});

function BoardsIndexRoute(): ReactElement {
  const { scope, create } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <BoardsListPage
      create={create}
      onNavigateBoard={(boardId) => void navigate({ to: "/boards/$boardId", params: { boardId } })}
      onScopeChange={useCallback(
        (next: BoardScope) =>
          void navigate({
            to: "/boards",
            search: next === "all" ? {} : { scope: next },
            replace: true,
          }),
        [navigate],
      )}
      scope={scope ?? "all"}
    />
  );
}
