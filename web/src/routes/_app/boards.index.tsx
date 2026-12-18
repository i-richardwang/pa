import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { type BoardScope, BoardsListPage, isBoardScope } from "#/features/boards";
import { boardsQueryOptions } from "#/queries";

type BoardsIndexSearch = { scope?: BoardScope };

export const Route = createFileRoute("/_app/boards/")({
  validateSearch: (search: Record<string, unknown>): BoardsIndexSearch =>
    isBoardScope(search.scope) && search.scope !== "all" ? { scope: search.scope } : {},
  loaderDeps: ({ search }) => ({ scope: search.scope ?? ("all" as const) }),
  loader: async ({ context, deps }) => {
    await context.queryClient.prefetchQuery(boardsQueryOptions({ scope: deps.scope }));
  },
  head: () => ({ meta: [{ title: "看板 · PA 人员分析" }] }),
  component: BoardsIndexRoute,
});

function BoardsIndexRoute(): ReactElement {
  const { scope } = Route.useSearch();
  const navigate = useNavigate();
  return (
    <BoardsListPage
      onNavigateBoard={(boardId) => void navigate({ to: "/boards/$boardId", params: { boardId } })}
      onScopeChange={(next) =>
        void navigate({
          to: "/boards",
          search: next === "all" ? {} : { scope: next },
          replace: true,
        })
      }
      scope={scope ?? "all"}
    />
  );
}
