import {
  createFileRoute,
  type ErrorComponentProps,
  redirect,
  useRouter,
} from "@tanstack/react-router";
import type { ReactElement } from "react";
import { LoginPage, sanitizeRedirect } from "#/features/auth";
import { pageTitle } from "#/lib/page_title";
import { sessionQueryOptions } from "#/queries";
import { PageFailure } from "#/ui/index";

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
    const oauth = "sig" in search || "client_id" in search;
    // Always refresh the mode and session, even for MCP login. Only the signed flow can
    // decide whether to reuse an existing session or ask the user to sign in again.
    const session = await context.queryClient.fetchQuery({
      ...sessionQueryOptions,
      staleTime: 0,
      retry: false,
    });
    if (!session.authMode || (session.principal && !oauth))
      throw redirect({ href: sanitizeRedirect(search.redirect), replace: true });
    return { authMode: session.authMode, oauth };
  },
  errorComponent: LoginFailure,
  head: () => ({
    meta: [{ title: pageTitle("登录") }],
  }),
  component: LoginRoute,
});

function LoginFailure({ error }: ErrorComponentProps): ReactElement {
  const router = useRouter();
  return <PageFailure error={error} retry={() => void router.invalidate()} />;
}

function LoginRoute(): ReactElement {
  const { authMode, oauth } = Route.useRouteContext();
  const search = Route.useSearch();
  const router = useRouter();

  return (
    <LoginPage
      authMode={authMode}
      oauth={oauth}
      onNavigate={(target) => router.navigate({ href: target, replace: true })}
      redirect={search.redirect}
    />
  );
}
