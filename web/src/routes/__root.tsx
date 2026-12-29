import { CardSearchInput, CardSpinner } from "@pa/result-view";
import type { QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  ScriptOnce,
  Scripts,
} from "@tanstack/react-router";
import type { ReactElement, ReactNode } from "react";
import "#/styles/app.css";
import {
  ErrorBoundary,
  SearchInput,
  Spinner,
  PageNotFound,
  ToastProvider,
  TooltipProvider,
  CHINESE,
  SIDEBAR_SCRIPT,
  UiScope,
} from "#/ui/index";

// 与 @pa/result-view theme_store.ts 同步：仅显式偏好写入 data-theme 与 colorScheme，
// 跟随系统时清理 data-theme 并声明 light dark，既防深色首屏闪烁又不破坏 system 偏好检测。
const THEME_SCRIPT =
  'try{var r=document.documentElement;if(localStorage.getItem("pa.nav-open")==="0"&&!localStorage.getItem("ui.sidebar"))localStorage.setItem("ui.sidebar","collapsed");localStorage.removeItem("pa.nav-open");var t=localStorage.getItem("pa-theme");if(t==="light"||t==="dark"){r.dataset.theme=t;r.style.colorScheme=t}else{delete r.dataset.theme;r.style.colorScheme="light dark"}}catch{}';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "application-name", content: "PA 人员分析" },
      { title: "PA 人员分析" },
    ],
    links: [
      { rel: "icon", sizes: "16x16 32x32 48x48", href: "/favicon.ico" },
      { rel: "icon", type: "image/svg+xml", sizes: "any", href: "/favicon.svg" },
      { rel: "apple-touch-icon", sizes: "180x180", href: "/apple-touch-icon.png" },
      { rel: "manifest", href: "/manifest.json" },
    ],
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
        <ScriptOnce>{THEME_SCRIPT + SIDEBAR_SCRIPT}</ScriptOnce>
        <HeadContent />
      </head>
      <body>
        <div className="isolate">
          <ErrorBoundary>
            <UiScope labels={CHINESE}>
              <TooltipProvider timeout={300}>
                <CardSearchInput value={SearchInput}>
                  <CardSpinner value={Spinner}>
                    <ToastProvider>{children}</ToastProvider>
                  </CardSpinner>
                </CardSearchInput>
              </TooltipProvider>
            </UiScope>
          </ErrorBoundary>
        </div>
        <Scripts />
      </body>
    </html>
  );
}
