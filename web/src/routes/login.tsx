import { createFileRoute, useRouter } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { LoginPage } from "#/features/auth";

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
  head: () => ({
    meta: [{ title: "登录 · PA 人员分析" }],
  }),
  component: LoginRoute,
});

function LoginRoute(): ReactElement {
  const { redirect } = Route.useSearch();
  const router = useRouter();

  return (
    <LoginPage
      onNavigate={(target) => {
        void router.navigate({ href: target, replace: true });
      }}
      redirect={redirect}
    />
  );
}
