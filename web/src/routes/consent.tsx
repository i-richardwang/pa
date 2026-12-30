import { createFileRoute } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { ConsentPage } from "#/features/auth";
import { pageTitle } from "#/lib/page_title";

export const Route = createFileRoute("/consent")({
  head: () => ({
    meta: [{ title: pageTitle("应用授权") }],
  }),
  component: ConsentRoute,
});

function ConsentRoute(): ReactElement {
  // 不传 TanStack Router 重新序列化过的 searchStr，让 ConsentPage 直接读取浏览器原始 window.location.search 以保留 Better Auth HMAC sig 字节级一致。
  return <ConsentPage />;
}
