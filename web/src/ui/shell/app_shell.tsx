import { shellShortcut } from "./workspace_keys";
import { ChevronLeftIcon, XIcon } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { hasPrimaryModifier, isEditableTarget } from "#/lib/keyboard";
import { usePageTitle, useRoutePageTitle } from "#/lib/page_title";
import { ErrorBoundary } from "#/ui/kit/error_boundary";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { useMediaQuery } from "#/ui/primitives/index";
import { Titlebar } from "#/ui/primitives/titlebar";
import { AppSidebar, type ShellUser } from "./app_sidebar.tsx";
import { CommandPalette } from "./command_palette.tsx";
import {
  pageColumn,
  ShellChromeProvider,
  useDetailCrumb,
  useSplitPage,
  useTitlebarActions,
  useTitlebarTabs,
  useTitlebarTitle,
} from "./layout_chrome.tsx";
import {
  availableShortcuts,
  COPILOT_KEY,
  pageMeasure,
  routeTitle,
  searchablePages,
} from "./navigation.ts";
import type { PaletteSources } from "./palette_item.tsx";
import { type AssistantPresentation, WORKSPACE_GAP, WORKSPACE_MIN } from "./workspace_layout";
import { ShortcutsDialog } from "./view_chrome.tsx";

/** The built-in agent as the shell knows it: something to open, which may be at work. */
type ShellCopilot = {
  presentation: AssistantPresentation;
  running: boolean;
  finished?: boolean;
  chatHref?: string;
  workspaceRef?: React.Ref<HTMLDivElement>;
  onToggle: () => void;
};

type AppShellProps = {
  user: ShellUser;
  /** Where the person is going; the sidebar marks it at once. */
  pathname: string;
  /** The page on screen, which stays the one left behind until the next is ready to show. */
  shownPathname?: string;
  onNavigate: (path: string) => void;
  onSignOut: () => void;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  watermark?: string;
  paletteSources?: PaletteSources;
  onPaletteOpenChange?: (open: boolean) => void;
  onCreateBoard?: () => void;
  title?: string;
  listChrome?: boolean;
  /** The page brings tabs to the title bar, which keeps their row free until it has mounted. */
  tabbed?: boolean;
  /** Absent where no built-in agent is configured. */
  copilot?: ShellCopilot;
  /** A panel beside the page, which stays while pages change. */
  aside?: React.ReactNode;
  children: React.ReactNode;
};

export function AppShell({
  user,
  pathname,
  shownPathname = pathname,
  onNavigate,
  onSignOut,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  watermark,
  paletteSources,
  onPaletteOpenChange,
  onCreateBoard,
  title,
  listChrome = false,
  tabbed = false,
  copilot,
  aside,
  children,
}: AppShellProps): React.ReactElement {
  const isAdmin = user.isAdmin ?? user.role === "admin";
  const hasCopilot = copilot !== undefined;
  const workspaceMin = hasCopilot ? WORKSPACE_MIN : undefined;
  const narrow = useMediaQuery(Magpie.sidebarNarrow(workspaceMin), {});
  const shortcuts = useMemo(() => availableShortcuts(hasCopilot, narrow), [hasCopilot, narrow]);
  const flatNavItems = useMemo(() => searchablePages(isAdmin, hasCopilot), [isAdmin, hasCopilot]);

  const [paletteOpen, setPaletteOpenState] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const setPaletteOpen = useCallback(
    (next: boolean) => {
      setPaletteOpenState(next);
      onPaletteOpenChange?.(next);
    },
    [onPaletteOpenChange],
  );

  const toggleCopilot = copilot?.onToggle;
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.defaultPrevented) return;
      const primaryModifier = hasPrimaryModifier(event);
      const key = event.code === "BracketLeft" ? "[" : event.key.toLowerCase();
      const shortcut = shortcuts.find(
        (item) =>
          item.keys.some((value) => value === key) &&
          item.primaryModifier === primaryModifier &&
          !event.altKey &&
          (!primaryModifier || !event.shiftKey) &&
          (item.withinEditable || !isEditableTarget(event.target)),
      );
      if (!shortcut || !shellShortcut(event)) return;
      event.preventDefault();
      switch (shortcut.id) {
        case "command_palette":
          setPaletteOpen(true);
          break;
        case "toggle_sidebar":
          Magpie.setSidebarCollapsed(document.documentElement.dataset.sidebar !== "collapsed");
          break;
        case "toggle_copilot":
          toggleCopilot?.();
          break;
        case "shortcuts_help":
          setShortcutsOpen((prev) => !prev);
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setPaletteOpen, shortcuts, toggleCopilot]);

  const resolvedTitle = title ?? routeTitle(shownPathname);
  useRoutePageTitle(resolvedTitle);

  return (
    <ShellChromeProvider>
      <Magpie.AppShell
        className="overflow-clip"
        sidebar={
          <AppSidebar
            workspaceMin={workspaceMin}
            chatHref={copilot?.chatHref}
            recent={paletteSources?.boards?.slice(0, 4)}
            watermark={watermark}
            onNavigate={onNavigate}
            onOpenAccount={onOpenAccount}
            onOpenKeys={onOpenKeys}
            onOpenSearch={() => setPaletteOpen(true)}
            onOpenSettings={onOpenSettings}
            onOpenShortcuts={() => setShortcutsOpen(true)}
            onSignOut={onSignOut}
            pathname={pathname}
            user={user}
          />
        }
      >
        <MainColumn
          aside={aside}
          copilot={copilot}
          listChrome={listChrome}
          onNavigate={onNavigate}
          pathname={shownPathname}
          tabbed={tabbed}
          title={resolvedTitle}
        >
          {children}
        </MainColumn>
      </Magpie.AppShell>
      <CommandPalette
        navItems={flatNavItems}
        onNavigate={onNavigate}
        onOpenAccount={onOpenAccount}
        onOpenChange={setPaletteOpen}
        onOpenKeys={onOpenKeys}
        onOpenSettings={onOpenSettings}
        onCreateBoard={onCreateBoard}
        open={paletteOpen}
        sources={paletteSources}
      />
      <ShortcutsDialog shortcuts={shortcuts} onOpenChange={setShortcutsOpen} open={shortcutsOpen} />
    </ShellChromeProvider>
  );
}

const PAGE_WIDTH = {
  reading: "[--page-width:832px]",
  list: "[--page-width:960px]",
  workspace: "[--page-width:1120px]",
  canvas: "[--page-width:1440px]",
} as const;

function MainColumn({
  listChrome,
  tabbed,
  title,
  pathname,
  onNavigate,
  copilot,
  aside,
  children,
}: {
  listChrome: boolean;
  tabbed: boolean;
  title: string;
  pathname: string;
  onNavigate: (path: string) => void;
  copilot: ShellCopilot | undefined;
  aside: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  const measure = pageMeasure(pathname);
  const split = useSplitPage();
  return (
    <div
      ref={copilot?.workspaceRef}
      className="@container/workspace relative flex min-h-0 min-w-0 flex-1 overflow-clip"
      style={{ gap: WORKSPACE_GAP }}
    >
      <div
        data-page-measure={measure}
        data-split-view={split || undefined}
        inert={
          copilot?.presentation === "cover" || copilot?.presentation === "expanded" || undefined
        }
        className={cn(
          "@container/page relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-3xl bg-page",
          PAGE_WIDTH[measure],
          copilot?.presentation === "hidden" && "[--assistant-inset:54px]",
          copilot?.presentation === "full" && "hidden",
        )}
      >
        <ShellTitlebar
          listChrome={listChrome}
          onNavigate={onNavigate}
          tabbed={tabbed}
          title={title}
        />
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            listChrome ? "overflow-hidden" : "overflow-y-auto",
          )}
        >
          <ErrorBoundary resetKey={pathname}>{children}</ErrorBoundary>
        </div>
      </div>
      {aside}
      {copilot && <AssistantToggle copilot={copilot} />}
    </div>
  );
}

function ShellTitlebar({
  listChrome,
  tabbed,
  title,
  onNavigate,
}: {
  listChrome: boolean;
  tabbed: boolean;
  title: string;
  onNavigate: (path: string) => void;
}): React.ReactElement {
  const titlebarTitle = useTitlebarTitle();
  const detailCrumb = useDetailCrumb();
  const titlebarActions = useTitlebarActions();
  const titlebarTabs = useTitlebarTabs();

  const hasTabs = tabbed || Boolean(titlebarTabs);
  usePageTitle(detailCrumb?.current);
  const [pastHeading, setPastHeading] = useState(false);
  useEffect(() => {
    const heading = detailCrumb?.heading?.current;
    if (!heading || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      // A resize can hide and reveal the heading in the same delivery.
      const latest = entries.at(-1);
      if (latest) setPastHeading(!latest.isIntersecting);
    });
    observer.observe(heading);
    return () => {
      observer.disconnect();
      setPastHeading(false);
    };
  }, [detailCrumb]);
  function handleCrumbClick(event: React.MouseEvent<HTMLAnchorElement>): void {
    if (
      !detailCrumb ||
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    if (detailCrumb.onParentNavigate) {
      detailCrumb.onParentNavigate();
    } else {
      onNavigate(detailCrumb.parentHref);
    }
  }

  return (
    <Titlebar className={cn(pageColumn, "h-auto min-h-titlebar flex-wrap gap-x-3 gap-y-0")}>
      <div
        className={cn(
          "flex h-titlebar min-w-0 flex-1 items-center truncate text-left font-medium text-title",
          hasTabs && "@md/page:flex-none",
        )}
      >
        {titlebarTitle ? (
          titlebarTitle
        ) : detailCrumb ? (
          <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1">
            <a
              aria-label={detailCrumb.parentLabel}
              className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1 rounded-full pr-2 text-ink-2 text-caption hover:text-ink"
              href={detailCrumb.parentHref}
              onClick={handleCrumbClick}
            >
              <ChevronLeftIcon className="size-4" />{" "}
              <span className="@max-xs/page:hidden">{detailCrumb.parentLabel}</span>
            </a>
            {(!detailCrumb.heading || pastHeading) && (
              <span aria-current="page" className="truncate text-body" title={detailCrumb.current}>
                {detailCrumb.current}
              </span>
            )}
          </nav>
        ) : listChrome ? (
          <h1 className="min-w-0 truncate">{title}</h1>
        ) : (
          title
        )}
      </div>
      {hasTabs && (
        <div
          className="order-last flex h-11 w-full min-w-0 items-start @md/page:order-none @md/page:h-titlebar @md/page:w-auto @md/page:items-center @md/page:mr-auto"
          data-slot="titlebar-tabs"
        >
          {titlebarTabs}
        </div>
      )}
      <div className="pa-titlebar-actions flex min-w-0 max-w-[80%] items-center gap-1 text-caption">
        {titlebarActions}
      </div>
    </Titlebar>
  );
}

function AssistantToggle({ copilot }: { copilot: ShellCopilot }) {
  const key = useRef<HTMLButtonElement>(null);
  const previous = useRef(copilot.presentation);
  useLayoutEffect(() => {
    // An empty-state action can unmount as soon as it opens the assistant.
    // Give focus a stable home only when the original opener could not take it back.
    const wasSidebar = previous.current !== "hidden" && previous.current !== "full";
    const focused = document.activeElement;
    if (
      wasSidebar &&
      copilot.presentation === "hidden" &&
      (focused === document.body || focused?.closest('[data-presentation="hidden"]'))
    )
      key.current?.focus({ preventScroll: true });
    previous.current = copilot.presentation;
  }, [copilot.presentation]);
  if (copilot.presentation === "full") return null;
  const sidebarOpen = copilot.presentation !== "hidden";
  return (
    <div
      className={cn(
        "absolute z-20 end-2.5 top-0 flex h-titlebar items-center",
        copilot.presentation === "expanded" && "hidden",
      )}
    >
      <Magpie.IconButton
        ref={key}
        data-assistant-toggle=""
        aria-expanded={sidebarOpen}
        size="lg"
        keys={["mod", COPILOT_KEY.toUpperCase()]}
        label={`${sidebarOpen ? "收起" : "打开"} AI 助手侧栏${sidebarOpen ? "" : copilot.running ? "（正在分析）" : copilot.finished ? "（分析结束）" : ""}`}
        pressed={sidebarOpen}
        side="bottom"
        onClick={copilot.onToggle}
        icon={
          copilot.presentation === "cover" ? (
            <XIcon />
          ) : (
            <>
              {/* Mirror Cromma's navigation fold key on the opposite edge. */}
              <Magpie.Glyph d="M6.5 4h11a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5h-11a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5m11 3.5v9" />
              {!sidebarOpen && (copilot.running || copilot.finished) ? (
                <span
                  className={cn(
                    "absolute top-0 right-0 size-1.5 rounded-full bg-excite",
                    copilot.running && "animate-pulse",
                  )}
                  data-slot={copilot.running ? "copilot-running" : "copilot-finished"}
                />
              ) : null}
            </>
          )
        }
      />
    </div>
  );
}
