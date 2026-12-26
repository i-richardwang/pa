import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useCallback } from "react";
import { AdminPage, type AdminTab, DEFAULT_USERS_QUERY, isAdminTab } from "#/features/admin";
import { readySoon } from "#/lib/route_data";
import {
  accessPacksQueryOptions,
  adminOrgDirectoryQueryOptions,
  auditQueryOptions,
  governanceQueryOptions,
  termsQueryOptions,
  usersQueryOptions,
} from "#/queries";

type AdminSearch = { tab?: AdminTab };

// 路由器把原始查询参数合并回校验结果，无效值须显式置空才不会漏到页面。
function validateAdminSearch(search: Record<string, unknown>): AdminSearch {
  return { tab: isAdminTab(search.tab) ? search.tab : undefined };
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
        tasks.push(
          queryClient.prefetchQuery(adminOrgDirectoryQueryOptions),
          queryClient.prefetchQuery(accessPacksQueryOptions),
        );
        if (context.session.authEnabled) {
          tasks.push(queryClient.prefetchQuery(usersQueryOptions(DEFAULT_USERS_QUERY)));
        }
        break;
      case "packs":
        tasks.push(queryClient.prefetchQuery(accessPacksQueryOptions));
        break;
      case "governance":
        break;
      case "terms":
        tasks.push(queryClient.prefetchQuery(termsQueryOptions));
        break;
      case "audit":
        tasks.push(queryClient.prefetchQuery(auditQueryOptions()));
        break;
    }
    await readySoon(tasks);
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
  return (
    <AdminPage
      onLeave={() => void navigate({ to: "/boards" })}
      onTabChange={openTab}
      tab={search.tab ?? "users"}
    />
  );
}
