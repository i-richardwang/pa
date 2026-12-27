import { createFileRoute } from "@tanstack/react-router";
import { UnitsPage } from "#/features/units";
import { prefetchCatalog, useCatalogNavigation } from "./-catalog";

export const Route = createFileRoute("/_app/sources")({
  loader: ({ context }) => prefetchCatalog(context.queryClient, "sources"),
  head: () => ({ meta: [{ title: "数据源 · PA 人员分析" }] }),
  component: SourcesRoute,
});

function SourcesRoute() {
  return <UnitsPage tab="sources" navigation={useCatalogNavigation()} />;
}
