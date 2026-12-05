import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { AdminPage, type AdminTab } from "#/features/admin";
import {
  catalogQueryOptions,
  feedbackQueryOptions,
  termsQueryOptions,
  usageSummaryQueryOptions,
  usersQueryOptions,
} from "#/queries";
import { SHELL_PATHS } from "#/ui/index";

export type AdminSearch = {
  tab?: AdminTab;
};

function parseAdminTab(value: unknown): AdminTab | undefined {
  if (
    value === "users" ||
    value === "map" ||
    value === "usage" ||
    value === "feedback" ||
    value === "terms"
  ) {
    return value;
  }
  return undefined;
}

export function validateAdminSearch(search: Record<string, unknown>): AdminSearch {
  const tab = parseAdminTab(search.tab);
  return tab ? { tab } : {};
}

export const Route = createFileRoute("/_app/admin")({
  validateSearch: validateAdminSearch,
  loaderDeps: ({ search }) => ({ tab: search.tab ?? ("users" as const) }),
  loader: async ({ context, deps }) => {
    if (context.session.principal?.role !== "admin") return;
    const tasks: Promise<unknown>[] = [context.queryClient.prefetchQuery(catalogQueryOptions)];
    switch (deps.tab) {
      case "users":
        tasks.push(
          context.queryClient.prefetchQuery(
            usersQueryOptions({ sort: "created_at", order: "desc", page: 1, page_size: 20 }),
          ),
        );
        break;
      case "usage":
        tasks.push(
          context.queryClient.prefetchQuery(usageSummaryQueryOptions({ days: 30 })),
          context.queryClient.prefetchQuery(usersQueryOptions({ page: 1, page_size: 200 })),
        );
        break;
      case "feedback":
        tasks.push(context.queryClient.prefetchQuery(feedbackQueryOptions({ status: "open" })));
        break;
      case "terms":
        tasks.push(context.queryClient.prefetchQuery(termsQueryOptions({ scope: "admin" })));
        break;
      case "map":
        break;
    }
    await Promise.all(tasks);
  },
  head: () => ({
    meta: [{ title: "系统管理 · PA 人员分析" }],
  }),
  component: AdminRoute,
});

function AdminRoute(): ReactElement {
  const search = Route.useSearch();
  const router = useRouter();
  const tab: AdminTab = search.tab ?? "users";

  return (
    <AdminPage
      onNavigateCatalog={(catalogTab, itemId) => {
        const params = new URLSearchParams({ tab: catalogTab, item: itemId });
        void router.navigate({ href: `${SHELL_PATHS.catalog}?${params.toString()}` });
      }}
      onTabChange={(nextTab) => {
        const params = new URLSearchParams({ tab: nextTab });
        void router.navigate({ href: `${SHELL_PATHS.admin}?${params.toString()}` });
      }}
      tab={tab}
    />
  );
}
