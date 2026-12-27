import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { UnitsPage, type UnitsTab } from "#/features/units";
import { prefetchCatalog, useCatalogNavigation } from "./-catalog";

export const Route = createFileRoute("/_app/views")({
  validateSearch: (search: Record<string, unknown>): { saved?: boolean; view?: string } => ({
    view: typeof search.view === "string" ? search.view : undefined,
    saved: search.saved === true || undefined,
  }),
  loaderDeps: ({ search }) => ({ saved: search.saved }),
  loader: ({ context, deps }) =>
    prefetchCatalog(context.queryClient, deps.saved ? "artifacts" : "views"),
  head: () => ({ meta: [{ title: "视图库 · PA 人员分析" }] }),
  component: ViewsRoute,
});

function ViewsRoute() {
  const { saved, view } = Route.useSearch();
  const navigate = useNavigate();
  const openTab = useCallback(
    (next: UnitsTab) =>
      void navigate({ to: "/views", search: { saved: next === "artifacts" || undefined } }),
    [navigate],
  );
  return (
    <UnitsPage
      tab={saved ? "artifacts" : "views"}
      linked={
        view && !saved
          ? { id: view, close: () => void navigate({ to: "/views", search: {}, replace: true }) }
          : undefined
      }
      navigation={useCatalogNavigation()}
      onTabChange={openTab}
    />
  );
}
