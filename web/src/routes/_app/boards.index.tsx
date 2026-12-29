import { createFileRoute, useNavigate, useLocation } from "@tanstack/react-router";
import { use, useEffect, useCallback, type ReactElement } from "react";
import {
  BOARDS_TAB_TITLE,
  CreateBoard,
  type BoardScope,
  BoardsListPage,
  BoardsPending,
  isBoardScope,
} from "#/features/boards";
import { continueVisit } from "#/shared/visit_history";
import { boardsQueryOptions } from "#/queries";

declare module "@tanstack/react-router" {
  interface HistoryState {
    boardList?: { scope?: BoardScope; visit?: string };
    focusBoard?: string;
  }
}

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
  const createBoard = use(CreateBoard);
  const changeScope = useCallback(
    (next?: BoardScope) =>
      navigate({
        to: "/boards",
        search: next === "all" ? {} : { scope: next },
        replace: true,
        state: continueVisit,
      }),
    [navigate],
  );
  useEffect(() => {
    if (create) void changeScope(scope).then(createBoard);
  }, [changeScope, create, scope, createBoard]);
  const state = useLocation({ select: (location) => location.state });
  return (
    <BoardsListPage
      createBoard={createBoard}
      focusBoard={state.focusBoard}
      onNavigateBoard={(boardId) =>
        void navigate({
          to: "/boards/$boardId",
          params: { boardId },
          state: { boardList: { scope, visit: state.__TSR_key } },
        })
      }
      onScopeChange={changeScope}
      scope={scope ?? "all"}
    />
  );
}
