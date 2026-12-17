import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { StudioPage, validateStudioSearch } from "#/features/studio";
import { studioContextQueryOptions } from "#/queries";

export const Route = createFileRoute("/_app/studio")({
  validateSearch: validateStudioSearch,
  loader: async ({ context }) => {
    await context.queryClient.prefetchQuery(studioContextQueryOptions);
  },
  head: () => ({ meta: [{ title: "工作台 · PA 人员分析" }] }),
  component: StudioRoute,
});

function StudioRoute(): ReactElement {
  const search = Route.useSearch();
  const navigate = useNavigate();
  return (
    <StudioPage
      onSearchChange={(next) => void navigate({ to: "/studio", search: next, replace: true })}
      search={search}
    />
  );
}
