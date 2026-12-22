import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useCallback } from "react";
import { AdminPage, type AdminTab, DEFAULT_USERS_QUERY, isAdminTab } from "#/features/admin";
import {
  auditQueryOptions,
  governanceQueryOptions,
  orgDirectoryQueryOptions,
  termsQueryOptions,
  usersQueryOptions,
  workspaceQueryOptions,
} from "#/queries";

type AdminSearch = { tab?: AdminTab };

function validateAdminSearch(search: Record<string, unknown>): AdminSearch {
  return isAdminTab(search.tab) ? { tab: search.tab } : {};
}

export const Route = createFileRoute("/_app/admin")({
  validateSearch: validateAdminSearch,
  loaderDeps: ({ search }) => ({ tab: search.tab ?? ("users" as const) }),
  loader: async ({ context, deps }) => {
    if (context.session.principal?.role !== "admin") return;
    const { queryClient } = context;
    const tasks: Promise<unknown>[] = [queryClient.prefetchQuery(governanceQueryOptions)];
    switch (deps.tab) {
      case "users":
        tasks.push(queryClient.prefetchQuery(orgDirectoryQueryOptions));
        if (context.session.authEnabled) {
          tasks.push(queryClient.prefetchQuery(usersQueryOptions(DEFAULT_USERS_QUERY)));
        }
        break;
      case "governance":
        tasks.push(queryClient.prefetchQuery(workspaceQueryOptions));
        break;
      case "terms":
        tasks.push(queryClient.prefetchQuery(termsQueryOptions));
        break;
      case "audit":
        tasks.push(queryClient.prefetchQuery(auditQueryOptions()));
        break;
    }
    await Promise.all(tasks);
  },
  head: () => ({ meta: [{ title: "系统管理 · PA 人员分析" }] }),
  component: AdminRoute,
});

function AdminRoute(): ReactElement {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const openTab = useCallback(
    (tab: AdminTab) => void navigate({ to: "/admin", search: { tab } }),
    [navigate],
  );
  return <AdminPage onTabChange={openTab} tab={search.tab ?? "users"} />;
}
