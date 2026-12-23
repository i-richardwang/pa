import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { LoginPage, sanitizeRedirect } from "#/features/auth";
import { sessionQueryOptions } from "#/queries";

type LoginSearch = Record<string, unknown> & {
  redirect?: string;
};

// 保留其余查询参数，避免 Better Auth OAuth 登录跳转携带的 client_id / sig 被路由校验裁剪。
function validateLoginSearch(search: Record<string, unknown>): LoginSearch {
  const { redirect, ...rest } = search;
  return {
    ...rest,
    ...(typeof redirect === "string" ? { redirect } : {}),
  };
}

export const Route = createFileRoute("/login")({
  validateSearch: validateLoginSearch,
  beforeLoad: async ({ context, search }) => {
    // 外部应用的授权登录带有签名参数，须由登录接口接着处理。
    if ("sig" in search) return;
    // 重新询问会话：缓存里过期的登录态会与应用路由的守卫互相跳转。
    const session = await context.queryClient
      .fetchQuery({ ...sessionQueryOptions, staleTime: 0, retry: false })
      .catch(() => null);
    if (session && (!session.authEnabled || session.authenticated))
      throw redirect({ href: sanitizeRedirect(search.redirect), replace: true });
  },
  head: () => ({
    meta: [{ title: "登录 · PA 人员分析" }],
  }),
  component: LoginRoute,
});

function LoginRoute(): ReactElement {
  const search = Route.useSearch();
  const router = useRouter();

  return (
    <LoginPage
      onNavigate={(target) => {
        void router.navigate({ href: target, replace: true });
      }}
      redirect={search.redirect}
    />
  );
}
