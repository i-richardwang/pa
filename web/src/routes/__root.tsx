import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  ScriptOnce,
  Scripts,
} from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";
import "#/styles/app.css";
import { ErrorBoundary, Magpie, PageNotFound, ToastProvider, TooltipProvider } from "#/ui/index";

// 与 @pa/result-view theme_store.ts 同步：仅显式偏好写入 data-theme 与 colorScheme，
// 跟随系统时清理 data-theme 并声明 light dark，既防深色首屏闪烁又不破坏 system 偏好检测。
const THEME_SCRIPT =
  'try{var r=document.documentElement;if(localStorage.getItem("pa.nav-open")==="0"&&!localStorage.getItem("ui.sidebar"))localStorage.setItem("ui.sidebar","collapsed");localStorage.removeItem("pa.nav-open");var t=localStorage.getItem("pa-theme");if(t==="light"||t==="dark"){r.dataset.theme=t;r.style.colorScheme=t}else{delete r.dataset.theme;r.style.colorScheme="light dark"}}catch{}';

const FAVICON_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%23202020'/%3E%3Ctext x='16' y='21' text-anchor='middle' font-family='Inter,sans-serif' font-size='14' font-weight='600' fill='%23ffffff'%3EPA%3C/text%3E%3C/svg%3E";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "PA 人员分析" },
    ],
    links: [{ rel: "icon", type: "image/svg+xml", href: FAVICON_URI }],
  }),
  notFoundComponent: RootNotFound,
  shellComponent: RootDocument,
});

function RootNotFound(): ReactElement {
  return (
    <div className="flex min-h-svh items-center justify-center bg-surface-primary p-6">
      <PageNotFound />
    </div>
  );
}

function RootDocument({ children }: { children: ReactNode }): ReactElement {
  return (
    <html data-style="cromma" lang="zh-CN" suppressHydrationWarning>
      <head>
        <ScriptOnce>{THEME_SCRIPT + Magpie.SIDEBAR_SCRIPT}</ScriptOnce>
        <HeadContent />
      </head>
      <body>
        <div className="isolate">
          <ErrorBoundary>
            <Magpie.UiScope labels={Magpie.CHINESE}>
              <TooltipProvider timeout={300}>
                <ToastProvider>{children}</ToastProvider>
              </TooltipProvider>
            </Magpie.UiScope>
          </ErrorBoundary>
        </div>
        <Scripts />
      </body>
    </html>
  );
}
