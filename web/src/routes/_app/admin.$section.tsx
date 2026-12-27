import { createFileRoute, notFound, useNavigate } from "@tanstack/react-router";
import { ADMIN_PAGES, isAdminSection, PageNotFound } from "#/ui/index";
import { AdminPage, DEFAULT_USERS_QUERY } from "#/features/admin";
import { readySoon } from "#/lib/route_data";
import {
  accessPacksQueryOptions,
  adminOrgDirectoryQueryOptions,
  auditQueryOptions,
  governanceQueryOptions,
  termsQueryOptions,
  usersQueryOptions,
} from "#/queries";

export const Route = createFileRoute("/_app/admin/$section")({
  beforeLoad: ({ params }) => {
    if (!isAdminSection(params.section)) throw notFound();
    return { section: params.section };
  },
  notFoundComponent: PageNotFound,
  loader: async ({ context, params }) => {
    if (context.session.principal?.role !== "admin") return;
    const { queryClient } = context;
    const tasks: Promise<unknown>[] = [];
    switch (params.section) {
      case "users":
        tasks.push(
          queryClient.prefetchQuery(governanceQueryOptions),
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
        tasks.push(queryClient.prefetchQuery(governanceQueryOptions));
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
  head: ({ params }) => ({
    meta: [
      {
        title: [
          ADMIN_PAGES.find((page) => page.key === params.section)?.label,
          "系统管理",
          "PA 人员分析",
        ]
          .filter(Boolean)
          .join(" · "),
      },
    ],
  }),
  component: AdminRoute,
});

function AdminRoute() {
  const { section } = Route.useRouteContext();
  const navigate = useNavigate();
  return <AdminPage onLeave={() => void navigate({ to: "/boards" })} tab={section} />;
}
