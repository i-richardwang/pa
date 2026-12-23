import { SparklesIcon } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { hasPrimaryModifier, isEditableTarget } from "#/lib/keyboard";
import { usePageTitle } from "#/lib/page_title";
import { ErrorBoundary } from "#/ui/kit/error_boundary";
import { Button } from "#/ui/primitives/button";
import { useOpenerFocus } from "#/ui/primitives/command";
import {
  SidebarInset,
  SidebarProvider,
  SidebarSearchButton,
  SidebarTrigger,
} from "#/ui/primitives/sidebar";
import { Titlebar } from "#/ui/primitives/titlebar";
import { AppSidebar, buildNavMainGroups, type ShellUser } from "./app_sidebar.tsx";
import { CommandPalette } from "./command_palette.tsx";
import {
  ShellChromeProvider,
  useDetailCrumb,
  useTitlebarActions,
  useTitlebarTabs,
  useTitlebarTitle,
} from "./layout_chrome.tsx";
import { availableShortcuts, routeTitle, visibleNavItems } from "./navigation.ts";
import type { PaletteItem, PaletteSources } from "./palette_item.tsx";
import { ShortcutsDialog } from "./view_chrome.tsx";

const NAV_OPEN_KEY = "pa.nav-open";

/** The built-in agent as the shell knows it: something to open, which may be at work. */
type ShellCopilot = {
  open: boolean;
  running: boolean;
  onToggle: () => void;
  /** The page on screen is the conversation itself, so the title bar offers no way to it. */
  onPage?: boolean;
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
  onPaletteSelect?: (item: PaletteItem) => void;
  title?: string;
  listChrome?: boolean;
  /** The page brings tabs to the title bar, which keeps their row free until it has mounted. */
  tabbed?: boolean;
  defaultSidebarOpen?: boolean;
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
  onPaletteSelect,
  title,
  listChrome = false,
  tabbed = false,
  defaultSidebarOpen = true,
  copilot,
  aside,
  children,
}: AppShellProps): React.ReactElement {
  const isAdmin = user.isAdmin ?? user.role === "admin";
  const resolvedGroups = useMemo(() => buildNavMainGroups(isAdmin), [isAdmin]);
  const flatNavItems = useMemo(() => visibleNavItems(isAdmin), [isAdmin]);

  const [sidebarOpen, setSidebarOpenState] = useState(defaultSidebarOpen);
  const [paletteOpen, setPaletteOpenState] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const paletteFocus = useOpenerFocus();

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const stored = window.localStorage.getItem(NAV_OPEN_KEY);
      if (stored === "0") setSidebarOpenState(false);
      else if (stored === "1") setSidebarOpenState(true);
    } catch {}
  }, []);

  const setSidebarOpen = useCallback((next: boolean) => {
    setSidebarOpenState(next);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(NAV_OPEN_KEY, next ? "1" : "0");
    } catch {}
  }, []);

  const setPaletteOpen = useCallback(
    (next: boolean) => {
      if (next) paletteFocus.capture();
      setPaletteOpenState(next);
      onPaletteOpenChange?.(next);
    },
    [onPaletteOpenChange, paletteFocus.capture],
  );

  const hasCopilot = copilot !== undefined;
  const toggleCopilot = copilot?.onToggle;
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKey = (event: KeyboardEvent) => {
      const primaryModifier = hasPrimaryModifier(event);
      const shortcut = availableShortcuts(hasCopilot).find(
        (item) =>
          item.key === event.key.toLowerCase() &&
          item.primaryModifier === primaryModifier &&
          (primaryModifier ? !event.shiftKey : !event.altKey) &&
          (item.withinEditable || !isEditableTarget(event.target)),
      );
      if (!shortcut) return;
      event.preventDefault();
      switch (shortcut.id) {
        case "command_palette":
          setPaletteOpen(!paletteOpen);
          break;
        case "toggle_sidebar":
          setSidebarOpen(!sidebarOpen);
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
  }, [paletteOpen, sidebarOpen, setPaletteOpen, setSidebarOpen, hasCopilot, toggleCopilot]);

  const resolvedTitle = title ?? routeTitle(shownPathname);

  return (
    <ShellChromeProvider>
      <SidebarProvider
        className="h-svh overflow-hidden"
        onOpenChange={setSidebarOpen}
        open={sidebarOpen}
      >
        <AppSidebar
          groups={resolvedGroups}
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
        <SidebarInset>
          <MainColumn
            aside={aside}
            copilot={copilot}
            listChrome={listChrome}
            onNavigate={onNavigate}
            onOpenSearch={() => setPaletteOpen(true)}
            pathname={shownPathname}
            sidebarOpen={sidebarOpen}
            tabbed={tabbed}
            title={resolvedTitle}
          >
            {children}
          </MainColumn>
        </SidebarInset>
      </SidebarProvider>
      <CommandPalette
        finalFocus={paletteFocus.finalFocus}
        navItems={flatNavItems}
        onNavigate={onNavigate}
        onOpenAccount={onOpenAccount}
        onOpenChange={setPaletteOpen}
        onOpenKeys={onOpenKeys}
        onOpenSettings={onOpenSettings}
        onSelectItem={onPaletteSelect}
        open={paletteOpen}
        sources={paletteSources}
      />
      <ShortcutsDialog copilot={hasCopilot} onOpenChange={setShortcutsOpen} open={shortcutsOpen} />
    </ShellChromeProvider>
  );
}

function MainColumn({
  sidebarOpen,
  listChrome,
  tabbed,
  title,
  pathname,
  onNavigate,
  onOpenSearch,
  copilot,
  aside,
  children,
}: {
  sidebarOpen: boolean;
  listChrome: boolean;
  tabbed: boolean;
  title: string;
  pathname: string;
  onNavigate: (path: string) => void;
  onOpenSearch: () => void;
  copilot: ShellCopilot | undefined;
  aside: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex min-h-0 flex-1 flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ShellTitlebar
          copilot={copilot}
          listChrome={listChrome}
          onNavigate={onNavigate}
          onOpenSearch={onOpenSearch}
          sidebarOpen={sidebarOpen}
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
    </div>
  );
}

/** A page at work on a phone may mark its actions `alone`, so that its title keeps room beside them. */
const ALONE_HIDDEN = "max-md:group-has-data-[titlebar=alone]/actions:hidden";

function ShellTitlebar({
  sidebarOpen,
  listChrome,
  tabbed,
  title,
  onNavigate,
  onOpenSearch,
  copilot,
}: {
  sidebarOpen: boolean;
  listChrome: boolean;
  tabbed: boolean;
  title: string;
  onNavigate: (path: string) => void;
  onOpenSearch: () => void;
  copilot: ShellCopilot | undefined;
}): React.ReactElement {
  const titlebarTitle = useTitlebarTitle();
  const detailCrumb = useDetailCrumb();
  const titlebarActions = useTitlebarActions();
  const titlebarTabs = useTitlebarTabs();
  const hasTabs = tabbed || Boolean(titlebarTabs);
  usePageTitle(detailCrumb?.current);
  // Decided by style, not by a measured width, so that the page as served already has its bar right.
  const wideHidden = sidebarOpen && "md:hidden";
  const wideNeeded = listChrome || Boolean(detailCrumb) || Boolean(titlebarActions);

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
    <Titlebar
      className={cn(
        "gap-0 max-md:h-auto max-md:min-h-titlebar max-md:flex-wrap",
        // The first row stays at the height it has on pages without tabs.
        hasTabs && "max-md:pt-1.25",
        !wideNeeded && wideHidden,
      )}
    >
      <SidebarTrigger className={cn("-ms-1", wideHidden)} title="打开侧栏" />
      <div
        className={cn(
          "flex min-w-24 items-center gap-1 truncate px-2.5 pb-0.5 text-left font-medium text-primary text-sm",
          hasTabs ? "max-md:flex-1 md:shrink-0" : "flex-1",
        )}
      >
        {titlebarTitle ? (
          titlebarTitle
        ) : detailCrumb ? (
          <nav aria-label="面包屑" className="flex min-w-0 items-center gap-1">
            <a
              className="hidden cursor-pointer truncate hover:opacity-60 sm:inline"
              href={detailCrumb.parentHref}
              onClick={handleCrumbClick}
            >
              {detailCrumb.parentLabel}
            </a>
            <span aria-hidden="true" className="hidden shrink-0 px-1.5 text-trans-15 sm:inline">
              /
            </span>
            <span aria-current="page" className="truncate" title={detailCrumb.current}>
              {detailCrumb.current}
            </span>
          </nav>
        ) : listChrome ? (
          <h1 className="min-w-0 truncate">{title}</h1>
        ) : (
          title
        )}
      </div>
      {hasTabs ? (
        // 窄屏下页签自成一行，标题与动作留在第一行；放不下时两端渐隐，静止时渐隐落在留白上。
        <div
          className="no-scrollbar min-h-titlebar min-w-0 overflow-x-auto mask-x-from-[calc(100%-1rem)] px-4 max-md:order-last max-md:-mx-3 max-md:basis-[calc(100%+(--spacing(6)))] md:-ml-2 md:flex-1"
          data-slot="titlebar-tabs"
        >
          {titlebarTabs}
        </div>
      ) : null}
      <div className="group/actions flex min-w-0 shrink-0 items-center gap-1">
        {titlebarActions}
        {copilot && !copilot.onPage ? (
          <Button
            aria-expanded={copilot.open}
            aria-label={copilot.running ? "AI 助手（正在分析）" : "AI 助手"}
            circular
            className={cn("relative", ALONE_HIDDEN, copilot.open && "bg-trans-5")}
            onClick={copilot.onToggle}
            size="icon"
            title="AI 助手"
            variant="tertiary"
          >
            <SparklesIcon aria-hidden="true" />
            {copilot.running ? (
              <span
                className="absolute top-1.5 right-1.5 size-1.5 animate-pulse rounded-full bg-interactive-base"
                data-slot="copilot-running"
              />
            ) : null}
          </Button>
        ) : null}
        <SidebarSearchButton
          className={cn(ALONE_HIDDEN, wideHidden)}
          onClick={onOpenSearch}
          title="全局搜索"
        />
      </div>
    </Titlebar>
  );
}
