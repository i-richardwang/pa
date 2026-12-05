import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { CatalogPage, type CatalogTab } from "#/features/catalog";
import { catalogQueryOptions, termsQueryOptions } from "#/queries";
import { SHELL_PATHS } from "#/ui/index";

export type CatalogSearch = {
  tab?: CatalogTab;
  item?: string;
};

function parseCatalogTab(value: unknown): CatalogTab | undefined {
  if (value === "metrics" || value === "dimensions" || value === "terms") {
    return value;
  }
  return undefined;
}

export function validateCatalogSearch(search: Record<string, unknown>): CatalogSearch {
  const tab = parseCatalogTab(search.tab);
  const item =
    typeof search.item === "string" && search.item.trim() ? search.item.trim() : undefined;
  return {
    ...(tab ? { tab } : {}),
    ...(item ? { item } : {}),
  };
}

export const Route = createFileRoute("/_app/catalog")({
  validateSearch: validateCatalogSearch,
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.prefetchQuery(catalogQueryOptions),
      context.queryClient.prefetchQuery(termsQueryOptions({ scope: "catalog" })),
    ]);
  },
  head: () => ({
    meta: [{ title: "数据字典 · PA 人员分析" }],
  }),
  component: CatalogRoute,
});

function CatalogRoute(): ReactElement {
  const search = Route.useSearch();
  const router = useRouter();
  const tab: CatalogTab = search.tab ?? "metrics";

  return (
    <CatalogPage
      item={search.item}
      onExploreMetric={(metricId) => {
        void router.navigate({
          href: `${SHELL_PATHS.explore}?metric=${encodeURIComponent(metricId)}`,
        });
      }}
      onSearchChange={(next) => {
        const params = new URLSearchParams();
        params.set("tab", next.tab);
        if (next.item) params.set("item", next.item);
        void router.navigate({ href: `${SHELL_PATHS.catalog}?${params.toString()}` });
      }}
      tab={tab}
    />
  );
}
