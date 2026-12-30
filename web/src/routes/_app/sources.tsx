import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { UnitsPage } from "#/features/units";
import { pageTitle } from "#/lib/page_title";
import { continueVisit } from "#/shared/visit_history";
import { prefetchCatalog, useCatalogNavigation } from "./-catalog";

export const Route = createFileRoute("/_app/sources")({
  validateSearch: (search: Record<string, unknown>): { source?: string } => ({
    source: typeof search.source === "string" ? search.source : undefined,
  }),
  loader: ({ context }) => prefetchCatalog(context.queryClient, "sources"),
  head: () => ({ meta: [{ title: pageTitle("数据源") }] }),
  component: SourcesRoute,
});

function SourcesRoute() {
  const navigate = useNavigate();
  const { source } = Route.useSearch();
  return (
    <UnitsPage
      linked={
        source
          ? {
              id: source,
              close: () =>
                void navigate({ to: "/sources", search: {}, replace: true, state: continueVisit }),
            }
          : undefined
      }
      tab="sources"
      navigation={useCatalogNavigation()}
    />
  );
}
