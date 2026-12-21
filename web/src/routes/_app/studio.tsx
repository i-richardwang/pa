import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, type ReactElement } from "react";
import { StudioPage, validateStudioSearch } from "#/features/studio";
import { studioContextQueryOptions } from "#/queries";

export const Route = createFileRoute("/_app/studio")({
  validateSearch: validateStudioSearch,
  loader: async ({ context }) => {
    await context.queryClient.prefetchQuery(studioContextQueryOptions);
  },
  head: () => ({ meta: [{ title: "探索 · PA 人员分析" }] }),
  component: StudioRoute,
});

function StudioRoute(): ReactElement {
  const search = Route.useSearch();
  const navigate = useNavigate();
  return (
    <StudioPage
      onOpenBoard={(boardId) => void navigate({ to: "/boards/$boardId", params: { boardId } })}
      onSearchChange={useCallback(
        (update) =>
          void navigate({
            to: "/studio",
            search: (current) => update(validateStudioSearch(current)),
            replace: true,
          }),
        [navigate],
      )}
      search={search}
    />
  );
}
