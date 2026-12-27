import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import { isUnitsTab, UnitsPage, type UnitsTab } from "#/features/units";
import { prefetchCatalog, useCatalogNavigation } from "./-catalog";

export const Route = createFileRoute("/_app/units")({
  validateSearch: (search: Record<string, unknown>) => ({
    tab: isUnitsTab(search.tab) ? search.tab : undefined,
    term: typeof search.term === "string" ? search.term : undefined,
  }),
  beforeLoad: ({ search: { tab, term } }) => {
    // 已分享的字典地址仍能打开同一个对象。
    if (tab === "views" || tab === "artifacts")
      throw redirect({
        to: "/views",
        search: { saved: tab === "artifacts" || undefined },
        replace: true,
      });
    if (tab === "terms") throw redirect({ to: "/terms", search: { term }, replace: true });
    if (tab === "sources") throw redirect({ to: "/sources", replace: true });
  },
  loaderDeps: ({ search }) => ({ personal: search.tab === "personal" }),
  loader: ({ context, deps }) =>
    prefetchCatalog(context.queryClient, deps.personal ? "personal" : "certified"),
  head: () => ({ meta: [{ title: "指标字典 · PA 人员分析" }] }),
  component: UnitsRoute,
});

function UnitsRoute() {
  const { tab } = Route.useSearch();
  const navigate = useNavigate();
  const openTab = useCallback(
    (next: UnitsTab) =>
      void navigate({
        to: "/units",
        search: { tab: next === "personal" ? next : undefined, term: undefined },
      }),
    [navigate],
  );
  return (
    <UnitsPage
      tab={tab === "personal" ? tab : "certified"}
      navigation={useCatalogNavigation()}
      onTabChange={openTab}
    />
  );
}
