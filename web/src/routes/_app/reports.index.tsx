import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { ReportsPage, type ReportsTab } from "#/features/reports";
import { catalogQueryOptions, reportsQueryOptions } from "#/queries";
import { SHELL_PATHS } from "#/ui/index";

export type ReportsSearch = {
  tab?: ReportsTab;
};

const VALID_TABS = new Set<ReportsTab>(["all", "mine", "history", "archived"]);

function validateReportsSearch(search: Record<string, unknown>): ReportsSearch {
  const raw = typeof search.tab === "string" ? search.tab : undefined;
  if (raw && VALID_TABS.has(raw as ReportsTab)) {
    return { tab: raw as ReportsTab };
  }
  return {};
}

export const Route = createFileRoute("/_app/reports/")({
  validateSearch: validateReportsSearch,
  loaderDeps: ({ search }) => ({ tab: search.tab ?? ("all" as const) }),
  loader: async ({ context, deps }) => {
    const tasks: Promise<unknown>[] = [context.queryClient.prefetchQuery(catalogQueryOptions)];
    if (deps.tab !== "history") {
      tasks.push(context.queryClient.prefetchQuery(reportsQueryOptions({ scope: deps.tab })));
    }
    await Promise.all(tasks);
  },
  head: () => ({
    meta: [{ title: "报告 · PA 人员分析" }],
  }),
  component: ReportsIndexRoute,
});

function ReportsIndexRoute(): ReactElement {
  const { tab } = Route.useSearch();
  const router = useRouter();
  const activeTab: ReportsTab = tab ?? "all";

  return (
    <ReportsPage
      onTabChange={(next) => {
        const href =
          next === "all"
            ? SHELL_PATHS.reports
            : `${SHELL_PATHS.reports}?tab=${encodeURIComponent(next)}`;
        void router.navigate({ href });
      }}
      tab={activeTab}
    />
  );
}
