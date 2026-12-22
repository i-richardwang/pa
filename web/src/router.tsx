import { configureProtocolLocale } from "@pa/kernel/protocol";
import { QueryClient } from "@tanstack/react-query";
import { createRouter as createTanStackRouter, type RouterOptions } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { queryDefaults } from "./queries";
import { routeTree } from "./routeTree.gen";

type SsrQueryClient = Parameters<typeof setupRouterSsrQueryIntegration>[0]["queryClient"];

export function getRouter() {
  configureProtocolLocale();
  const queryClient = new QueryClient({ defaultOptions: queryDefaults });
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
}
