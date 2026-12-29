import { OrgScopeSchema, type OrgScope } from "@pa/kernel/protocol";
import { createFileRoute, useNavigate, useLocation } from "@tanstack/react-router";
import { type ReactElement, useCallback } from "react";
import { BOARDS_TAB_TITLE, BoardPage, BoardsPending } from "#/features/boards";
import { boardQueryOptions } from "#/queries";

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export const Route = createFileRoute("/_app/boards/$boardId")({
  validateSearch: (
    s: Record<string, unknown>,
  ): { org?: OrgScope; month?: string; latest?: boolean; compare?: "yoy" | "mom" } => {
    // 路由器把原始查询参数合并回校验结果，无效值须显式置空才不会漏到页面。
    const month = typeof s.month === "string" && MONTH_RE.test(s.month) ? s.month : undefined;
    return {
      org: OrgScopeSchema.safeParse(s.org).data,
      month,
      latest: s.latest === true || undefined,
      compare: s.compare === "yoy" || s.compare === "mom" ? s.compare : undefined,
    };
  },
  loader: async ({ context, params }) => {
    await context.queryClient.prefetchQuery(boardQueryOptions(params.boardId));
  },
  head: () => ({ meta: [{ title: BOARDS_TAB_TITLE }] }),
  pendingComponent: BoardsPending,
  pendingMs: 300,
  component: BoardDetailRoute,
});

function BoardDetailRoute(): ReactElement {
  const search = Route.useSearch();
  const href = useLocation({ select: (location) => location.href });
  const boardList = useLocation({ select: (location) => location.state.boardList });
  const { boardId } = Route.useParams();
  const navigate = useNavigate();
  const toList = useCallback(
    () =>
      void navigate({
        to: "/boards",
        search: { scope: boardList?.scope },
        state: { restoreVisit: boardList?.visit, focusBoard: boardId },
      }),
    [navigate, boardList, boardId],
  );
  const openBoard = useCallback(
    (id: string) => void navigate({ to: "/boards/$boardId", params: { boardId: id }, search: {} }),
    [navigate],
  );
  return (
    <BoardPage
      boardId={boardId}
      key={boardId}
      onNavigateList={toList}
      onOpenInExplore={({ runId, artifactId }) =>
        void navigate({
          to: "/explore",
          state: { boardList, exploreOrigin: { kind: "board", href } },
          search: runId ? { run: runId } : { artifact: artifactId },
        })
      }
      onOpenBoard={openBoard}
      onViewportChange={(v) =>
        void navigate({
          to: "/boards/$boardId",
          params: { boardId },
          replace: true,
          state: { boardList },
          search: {
            org: v.org ?? undefined,
            month: v.month ?? undefined,
            latest: v.latest || undefined,
            compare: v.compare,
          },
        })
      }
      viewport={{
        org: search.org ?? null,
        month: search.month ?? null,
        latest: !!search.latest,
        compare: search.compare,
      }}
    />
  );
}
