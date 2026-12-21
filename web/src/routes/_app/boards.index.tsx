import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, type ReactElement } from "react";
import { type BoardScope, BoardsListPage, isBoardScope } from "#/features/boards";
import { boardsQueryOptions } from "#/queries";

type BoardsIndexSearch = { create?: boolean; scope?: BoardScope };

export const Route = createFileRoute("/_app/boards/")({
  validateSearch: (search: Record<string, unknown>): BoardsIndexSearch => ({
    ...(isBoardScope(search.scope) && search.scope !== "all" ? { scope: search.scope } : {}),
    ...(search.create === true && { create: true }),
  }),
  loaderDeps: ({ search }) => ({ scope: search.scope ?? ("all" as const) }),
  loader: async ({ context, deps }) => {
    await context.queryClient.prefetchQuery(boardsQueryOptions({ scope: deps.scope }));
  },
  head: () => ({ meta: [{ title: "看板 · PA 人员分析" }] }),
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
