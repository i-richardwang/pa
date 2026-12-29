import { configureProtocolLocale } from "@pa/kernel/protocol";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { createRouter as createTanStackRouter, type RouterOptions } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { isUnauthorizedError } from "./lib/errors";
import { queryDefaults, queryKeys } from "./queries";
import { routeTree } from "./routeTree.gen";

type SsrQueryClient = Parameters<typeof setupRouterSsrQueryIntegration>[0]["queryClient"];

export function getRouter() {
  configureProtocolLocale();
  // A refused request may mean the session has ended: ask again, and the app route acts on it.
  const checkSession = (error: unknown) => {
    if (isUnauthorizedError(error))
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
  };
  const queryClient: QueryClient = new QueryClient({
    defaultOptions: queryDefaults,
    queryCache: new QueryCache({
      onError: (error, query) => {
        const isCurrentSession =
          query.queryKey[0] === queryKeys.session[0] && query.queryKey[1] === queryKeys.session[1];
        if (!isCurrentSession) checkSession(error);
      },
    }),
    mutationCache: new MutationCache({ onError: checkSession }),
  });
  const router = createTanStackRouter({
    routeTree,
    context: { queryClient },
    defaultRemountDeps: (({ params }) => params) satisfies RouterOptions<
      typeof routeTree,
      "never"
    >["defaultRemountDeps"],
    scrollRestoration: true,
  });
  // @tanstack/react-query 与 @tanstack/router-ssr-query-core 解析到不同 patch 版本的 query-core，
  // 私有字段导致名义类型不兼容，运行时接口一致。
  setupRouterSsrQueryIntegration({
    router,
    queryClient: queryClient as unknown as SsrQueryClient,
  });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
  interface HistoryState {
    exploreTab?: "saved";
    exploreOrigin?: { label: "看板" | "对话" | "上页"; href: string };
    restoreDock?: boolean;
    chatOrigin?: string;
    copilotNav?: { kind: "expand" | "dock" | "object"; token: number; slotKey?: string };
  }
}
