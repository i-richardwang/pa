import { OrgScopeSchema, type OrgScope } from "@pa/kernel/protocol";
import { createFileRoute, useNavigate, useBlocker } from "@tanstack/react-router";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { BOARDS_TAB_TITLE, BoardPage, BoardsPending } from "#/features/boards";
import { Magpie } from "#/ui/index";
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
  const { boardId } = Route.useParams();
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
  const saveBeforeLeave = useRef<() => Promise<boolean>>(undefined);
  const trackDraft = useCallback((pending: boolean, save?: () => Promise<boolean>) => {
    saveBeforeLeave.current = save;
    setDirty(pending);
  }, []);
  // A submitted write cannot be discarded. Resolve it first and only ask about unsaved work.
  const blocker = useBlocker({
    disabled: !dirty,
    shouldBlockFn: async () => !(await saveBeforeLeave.current?.()),
    withResolver: true,
  });
  const proceed = blocker.proceed;
  useEffect(() => {
    if (!dirty) proceed?.();
  }, [dirty, proceed]);
  const toList = useCallback(() => void navigate({ to: "/boards" }), [navigate]);
  const openArtifactInStudio = useCallback(
    (artifactId: string) => void navigate({ to: "/studio", search: { artifact: artifactId } }),
    [navigate],
  );
  const openBoard = useCallback(
    (id: string) => void navigate({ to: "/boards/$boardId", params: { boardId: id }, search: {} }),
    [navigate],
  );
  return (
    <>
      {blocker.status === "blocked" ? (
        <Magpie.ConfirmDialog
          open
          title="放弃未保存的修改？"
          description="离开后将丢失本页未保存的修改。已保存的内容不受影响。"
          confirmLabel="放弃并离开"
          variant="danger"
          onConfirm={blocker.proceed}
          onOpenChange={(open) => {
            if (!open) blocker.reset();
          }}
        />
      ) : null}
      <BoardPage
        onDirty={trackDraft}
        boardId={boardId}
        key={boardId}
        onNavigateList={toList}
        onOpenArtifactInStudio={openArtifactInStudio}
        onOpenBoard={openBoard}
        onViewportChange={(v) =>
          void navigate({
            to: "/boards/$boardId",
            params: { boardId },
            replace: true,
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
    </>
  );
}
