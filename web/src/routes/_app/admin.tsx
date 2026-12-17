import { createFileRoute, useNavigate } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { AdminPage, type AdminTab, isAdminTab } from "#/features/admin";
import {
  auditQueryOptions,
  feedbackQueryOptions,
  governanceQueryOptions,
  orgDirectoryQueryOptions,
  termsQueryOptions,
  usersQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { DEFAULT_PAGE_SIZE } from "#/ui/index";

export type AdminSearch = { tab?: AdminTab };

export function validateAdminSearch(search: Record<string, unknown>): AdminSearch {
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
          tasks.push(
            queryClient.prefetchQuery(
              usersQueryOptions({ sort: "created_at", order: "desc", page: 1, page_size: 20 }),
            ),
          );
        }
        break;
      case "governance":
        tasks.push(queryClient.prefetchQuery(workspaceQueryOptions));
        break;
      case "terms":
        tasks.push(queryClient.prefetchQuery(termsQueryOptions));
        break;
      case "feedback":
        tasks.push(
          queryClient.prefetchQuery(
            feedbackQueryOptions({
              status: "open",
              limit: DEFAULT_PAGE_SIZE,
              offset: 0,
              sort: "last_seen",
            }),
          ),
        );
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
  return (
    <AdminPage
      onTabChange={(tab) => void navigate({ to: "/admin", search: { tab } })}
      tab={search.tab ?? "users"}
    />
  );
}
