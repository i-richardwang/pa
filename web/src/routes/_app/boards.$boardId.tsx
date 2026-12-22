import { OrgScopeSchema, type OrgScope } from "@pa/kernel/protocol";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useCallback } from "react";
import { BoardPage } from "#/features/boards";
import { boardQueryOptions } from "#/queries";

export const Route = createFileRoute("/_app/boards/$boardId")({
  validateSearch: (
    s: Record<string, unknown>,
  ): { org?: OrgScope; month?: string; latest?: boolean; compare?: "yoy" | "mom" } => {
    const org = s.org !== undefined ? OrgScopeSchema.safeParse(s.org) : null;
    return {
      ...(org?.success && { org: org.data }),
      ...(typeof s.month === "string" &&
        /^\d{4}-(0[1-9]|1[0-2])$/.test(s.month) && { month: s.month }),
      ...(s.latest === true && { latest: true }),
      ...(s.compare === "yoy" || s.compare === "mom" ? { compare: s.compare } : {}),
    };
  },
  loader: async ({ context, params }) => {
    await context.queryClient.prefetchQuery(boardQueryOptions(params.boardId));
  },
  head: () => ({ meta: [{ title: "看板 · PA 人员分析" }] }),
  component: BoardDetailRoute,
});

function BoardDetailRoute(): ReactElement {
  const search = Route.useSearch();
  const { boardId } = Route.useParams();
  const navigate = useNavigate();
  const toList = useCallback(() => void navigate({ to: "/boards" }), [navigate]);
  const openArtifactInStudio = useCallback(
    (artifactId: string) => void navigate({ to: "/studio", search: { artifact: artifactId } }),
    [navigate],
  );
  return (
    <BoardPage
      boardId={boardId}
      viewport={{
        org: search.org ?? null,
        month: search.month ?? null,
        latest: !!search.latest,
        compare: search.compare,
      }}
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
      onOpenBoard={(id) =>
        void navigate({ to: "/boards/$boardId", params: { boardId: id }, search: {} })
      }
      key={boardId}
      onNavigateList={toList}
      onOpenArtifactInStudio={openArtifactInStudio}
    />
  );
}
