import { SparklesIcon } from "lucide-react";
import type * as React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "#/lib/cn";
import { hasPrimaryModifier, isEditableTarget } from "#/lib/keyboard";
import { useIsMobile } from "#/lib/use-mobile";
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
import {
  AppSidebar,
  buildNavMainGroups,
  type NavMainGroup,
  type ShellUser,
} from "./app_sidebar.tsx";
import { CommandPalette } from "./command_palette.tsx";
import {
  ShellChromeProvider,
  useDetailCrumb,
  useTitlebarActions,
  useTitlebarTabs,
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
};

type AppShellProps = {
  user: ShellUser;
  pathname: string;
  onNavigate: (path: string) => void;
  onSignOut: () => void;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  watermark?: string;
  paletteSources?: PaletteSources;
  onPaletteOpenChange?: (open: boolean) => void;
  onPaletteSelect?: (item: PaletteItem) => void;
  navGroups?: readonly NavMainGroup[];
  title?: string;
  listChrome?: boolean;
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
  onNavigate,
  onSignOut,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  watermark,
  paletteSources,
  onPaletteOpenChange,
  onPaletteSelect,
  navGroups,
  title,
  listChrome = false,
  defaultSidebarOpen = true,
  copilot,
  aside,
  children,
}: AppShellProps): React.ReactElement {
  const isAdmin = user.isAdmin ?? user.role === "admin";
  const resolvedGroups = useMemo(
    () => navGroups ?? buildNavMainGroups(isAdmin),
    [navGroups, isAdmin],
  );
  const flatNavItems = useMemo(() => {
    if (!navGroups) return visibleNavItems(isAdmin);
    return navGroups.flatMap((group) =>
      group.items.map((item) => ({
        key: item.key,
        path: item.path,
        label: item.title,
      })),
    );
  }, [navGroups, isAdmin]);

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

  const resolvedTitle = title ?? routeTitle(pathname, flatNavItems);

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
        <SidebarInset className="min-h-0 bg-app-background">
          <MainColumn
            aside={aside}
            copilot={copilot}
            listChrome={listChrome}
            onNavigate={onNavigate}
            onOpenSearch={() => setPaletteOpen(true)}
            pathname={pathname}
            sidebarOpen={sidebarOpen}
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

function ShellTitlebar({
  sidebarOpen,
  listChrome,
  title,
  onNavigate,
  onOpenSearch,
  copilot,
}: {
  sidebarOpen: boolean;
  listChrome: boolean;
  title: string;
  onNavigate: (path: string) => void;
  onOpenSearch: () => void;
  copilot: ShellCopilot | undefined;
}): React.ReactElement | null {
  const detailCrumb = useDetailCrumb();
  const titlebarActions = useTitlebarActions();
  const titlebarTabs = useTitlebarTabs();
  const isMobile = useIsMobile();
  const showTrigger = !sidebarOpen || isMobile;
  const showBar = listChrome || Boolean(detailCrumb) || Boolean(titlebarActions) || showTrigger;
  if (!showBar) return null;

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
    <Titlebar className="gap-0">
      {showTrigger ? <SidebarTrigger className="-ms-1" title="打开侧栏" /> : null}
      <div className="flex min-w-0 flex-1 items-center gap-1 truncate px-2.5 pb-0.5 text-left font-medium text-primary text-sm">
        {detailCrumb ? (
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
            <span aria-current="page" className="truncate">
              {detailCrumb.current}
            </span>
          </nav>
        ) : listChrome ? (
          <h1 className="min-w-0 truncate">{title}</h1>
        ) : (
          title
        )}
        <div
          className="no-scrollbar ml-4 min-w-0 flex-1 overflow-x-auto empty:hidden max-md:scroll-pe-4 max-md:[mask-image:linear-gradient(to_left,transparent,#000_16px)]"
          data-slot="titlebar-tabs"
        >
          {titlebarTabs}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {titlebarActions}
        {copilot ? (
          <Button
            aria-expanded={copilot.open}
            aria-label={copilot.running ? "AI 副驾（正在分析）" : "AI 副驾"}
            className="relative"
            onClick={copilot.onToggle}
            size="icon-sm"
            title="AI 副驾"
            variant="tertiary"
          >
            <SparklesIcon aria-hidden="true" />
            {copilot.running ? (
              <span
                className="absolute top-0.5 right-0.5 size-1.5 animate-pulse rounded-full bg-interactive-base"
                data-slot="copilot-running"
              />
            ) : null}
          </Button>
        ) : null}
        {showTrigger ? <SidebarSearchButton onClick={onOpenSearch} title="全局搜索" /> : null}
      </div>
    </Titlebar>
  );
}
