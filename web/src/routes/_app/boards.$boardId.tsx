import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useCallback } from "react";
import { BoardPage } from "#/features/boards";
import { boardQueryOptions } from "#/queries";

export const Route = createFileRoute("/_app/boards/$boardId")({
  loader: async ({ context, params }) => {
    await context.queryClient.prefetchQuery(boardQueryOptions(params.boardId));
  },
  head: () => ({ meta: [{ title: "看板 · PA 人员分析" }] }),
  component: BoardDetailRoute,
});

function BoardDetailRoute(): ReactElement {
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
      key={boardId}
      onNavigateList={toList}
      onOpenArtifactInStudio={openArtifactInStudio}
    />
  );
}
