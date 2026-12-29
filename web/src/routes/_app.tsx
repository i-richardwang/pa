import { periodText } from "@pa/kernel/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  type ErrorComponentProps,
  Outlet,
  redirect,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { type ReactElement, useCallback, useEffect, useMemo, useState } from "react";
import { AccountDialog, ApiKeysDialog } from "#/features/auth";
import { type ExploreSearch, exploreTarget } from "#/features/explore";
import {
  artifactsQueryOptions,
  boardsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  queryKeys,
  queryRoots,
  sessionQueryOptions,
  agentConfigQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { AgentCopilotProvider, useAgentCopilot } from "#/shared/agent/copilot_context";
import { useWorkspaceLayout, type WorkspaceNavState } from "#/shared/agent/use_workspace_layout";
import { AgentWorkspace } from "#/shared/agent/AgentWorkspace";
import {
  AppShell,
  PageFailure,
  type PaletteSources,
  SHELL_PATHS,
  type ShellUser,
  toastManager,
  buildPaletteSources,
} from "#/ui/index";

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQueryOptions);
    if (session.authEnabled && (!session.authenticated || !session.principal)) {
      const target = location.href || SHELL_PATHS.boards;
      throw redirect({
        href: `/login?${new URLSearchParams({ redirect: target }).toString()}`,
        replace: true,
      });
    }
    return { session };
  },
  errorComponent: AppFailure,
  component: AppRoute,
});

/** Nothing of the workspace can show, most likely because the session could not be read. */
function AppFailure({ error }: ErrorComponentProps): ReactElement {
  const router = useRouter();
  return <PageFailure error={error} retry={() => void router.invalidate()} />;
}

/** List pages own a fixed control bar and scroll their body themselves. */
const LIST_CHROME_PATHS = new Set<string>([
  SHELL_PATHS.boards,
  SHELL_PATHS.explore,
  SHELL_PATHS.units,
  SHELL_PATHS.admin,
  SHELL_PATHS.terms,
  SHELL_PATHS.sources,
]);

/** Holds the conversation above every page, so that it outlives going from one to another. */
function AppRoute(): ReactElement {
  const config = useQuery(agentConfigQueryOptions);
  const router = useRouter();
  const chatId = useRouterState({
    select: (state) => {
      const match = state.matches.at(-1);
      if (match?.routeId === "/_app/chat/") return null;
      if (match?.routeId === "/_app/chat/$sessionId") return match.params.sessionId;
      return undefined;
    },
  });
  const chatOrigin = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).state.chatOrigin,
  });
  const copilotNav = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).state.copilotNav,
  });
  const restoreDock = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).state.restoreDock,
  });
  const navState = useMemo<WorkspaceNavState>(
    () => ({ chatOrigin, copilotNav, restoreDock }),
    [chatOrigin, copilotNav, restoreDock],
  );
  const onChatChange = useCallback(
    (id: string | undefined, replace: boolean, fromId?: string) => {
      const currentPath = router.state.location.pathname.replace(/\/$/, "");
      if (replace && currentPath !== chatHref(fromId)) return;
      const origin = (router.state.resolvedLocation ?? router.state.location).state.chatOrigin;
      void router.navigate({
        href: chatHref(id),
        replace,
        ...(origin && { state: { chatOrigin: origin } }),
      });
    },
    [router],
  );
  return (
    <AgentCopilotProvider
      enabled={config.data?.agent_enabled === true}
      chatId={chatId}
      expandSlot={copilotNav?.kind === "expand" ? copilotNav : undefined}
      onChatChange={onChatChange}
    >
      <AppLayout isChat={chatId !== undefined} navState={navState} />
    </AgentCopilotProvider>
  );
}

function chatHref(id?: string) {
  return id ? `/chat/${encodeURIComponent(id)}` : "/chat";
}

function AppLayout({
  isChat,
  navState,
}: {
  isChat: boolean;
  navState: WorkspaceNavState;
}): ReactElement | null {
  const copilot = useAgentCopilot();
  const routeContext = Route.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const shownPathname = useRouterState({
    // An index route ends in a slash that its address does not have.
    select: (state) => state.matches.at(-1)?.pathname.replace(/(.)\/$/, "$1") ?? pathname,
  });
  const exploreHasTarget = useRouterState({
    select: (state) => {
      const match = state.matches.at(-1);
      if (match?.routeId !== "/_app/explore") return false;
      return exploreTarget(match.search as ExploreSearch) !== null;
    },
  });

  const sessionQuery = useQuery(sessionQueryOptions);
  const session = sessionQuery.data ?? routeContext.session;
  const principal = session.principal;

  // The route guard runs on navigation only, so a session that ended meanwhile purges caches and runs it again.
  useEffect(() => {
    if (!principal) {
      queryClient.removeQueries({ queryKey: queryRoots.subjectData });
      queryClient.removeQueries({ queryKey: queryRoots.admin });
      queryClient.removeQueries({ queryKey: queryKeys.apiKeys });
      void router.invalidate();
    }
  }, [principal, queryClient, router]);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);

  const viewsQuery = useQuery({ ...officialViewsQueryOptions, enabled: paletteOpen });
  const unitsQuery = useQuery({ ...certifiedUnitsQueryOptions, enabled: paletteOpen });
  const boardsQuery = useQuery(boardsQueryOptions());
  const workspace = useQuery(workspaceQueryOptions);
  const watermark = workspace.data?.sources
    .flatMap((source) => source.watermark ?? [])
    .sort()
    .at(-1);
  const terms = useQuery({ ...visibleTermsQueryOptions, enabled: paletteOpen });
  const personal = useQuery({ ...personalMetricsQueryOptions, enabled: paletteOpen });
  const artifactsQuery = useQuery({ ...artifactsQueryOptions, enabled: paletteOpen });

  const navigate = useCallback(
    (path: string, state?: WorkspaceNavState) => {
      void router.navigate({ href: path, ...(state && { state }) });
    },
    [router],
  );

  const handleSignOut = useCallback(async () => {
    if (session.authEnabled) {
      const response = await fetch("/api/auth/sign-out", {
        method: "POST",
        credentials: "include",
      }).catch(() => null);
      // Leaving now would look signed out while the session lives on.
      if (!response || (!response.ok && response.status !== 401)) {
        toastManager.add({
          type: "error",
          title: "退出登录失败",
          description: "请检查网络后重试",
        });
        return;
      }
    }
    queryClient.clear();
    void router.navigate({ href: "/login", replace: true });
  }, [queryClient, router, session.authEnabled]);

  const paletteSources = useMemo<PaletteSources>(() => {
    if (!paletteOpen) return { boards: boardsQuery.data };
    return {
      personal: personal.data,
      terms: terms.data,
      ...buildPaletteSources({
        views: viewsQuery.data ?? (viewsQuery.isError ? [] : undefined),
        units: unitsQuery.data ?? (unitsQuery.isError ? [] : undefined),
        boards: boardsQuery.data ?? (boardsQuery.isError ? [] : undefined),
        artifacts: artifactsQuery.data ?? (artifactsQuery.isError ? [] : undefined),
        isLoading:
          viewsQuery.isPending ||
          unitsQuery.isPending ||
          boardsQuery.isPending ||
          artifactsQuery.isPending ||
          personal.isPending ||
          terms.isPending,
        incomplete:
          viewsQuery.isError ||
          unitsQuery.isError ||
          boardsQuery.isError ||
          artifactsQuery.isError ||
          personal.isError ||
          terms.isError,
      }),
    };
  }, [
    paletteOpen,
    personal.data,
    terms.data,
    personal.isPending,
    personal.isError,
    terms.isPending,
    terms.isError,
    viewsQuery.data,
    viewsQuery.isError,
    viewsQuery.isPending,
    unitsQuery.data,
    unitsQuery.isError,
    unitsQuery.isPending,
    boardsQuery.data,
    boardsQuery.isError,
    boardsQuery.isPending,
    artifactsQuery.data,
    artifactsQuery.isError,
    artifactsQuery.isPending,
  ]);

  const currentHref = useRouterState({
    select: (state) => (state.resolvedLocation ?? state.location).href,
  });
  const { enabled, isRunning, toggleCopilot, focusComposer } = copilot;
  const {
    workspaceRef,
    bounds,
    overlay,
    presentation,
    finished,
    openObject,
    expand,
    dock,
    mounted,
    hasOrigin,
  } = useWorkspaceLayout(copilot, isChat, navigate, navState, currentHref);
  const chat = chatHref(copilot.sessionId);
  const goTo = useCallback(
    (path: string) => navigate(path === "/chat" ? chat : path),
    [chat, navigate],
  );
  if (!principal) return null;

  const user: ShellUser = {
    name: principal.name,
    email: principal.email,
    role: principal.role,
    isAdmin: principal.role === "admin",
  };

  return (
    <>
      <AppShell
        aside={
          mounted ? (
            <AgentWorkspace
              presentation={presentation}
              overlay={overlay}
              bounds={bounds ?? undefined}
              onNavigate={openObject}
              hasOrigin={hasOrigin}
              onExpand={() =>
                expand((router.state.resolvedLocation ?? router.state.location).href, chat)
              }
              onDock={() => dock(SHELL_PATHS.boards)}
            />
          ) : null
        }
        copilot={
          enabled
            ? {
                workspaceRef,
                chatHref: chat,
                open: presentation === "docked",
                covering: presentation === "docked" && overlay,
                running: isRunning,
                finished,
                onPage: presentation === "full",
                onToggle: isChat ? focusComposer : toggleCopilot,
              }
            : undefined
        }
        listChrome={LIST_CHROME_PATHS.has(shownPathname) || shownPathname.startsWith("/admin/")}
        tabbed={
          shownPathname === SHELL_PATHS.units ||
          (shownPathname === SHELL_PATHS.explore && !exploreHasTarget)
        }
        onNavigate={goTo}
        onOpenAccount={() => setAccountOpen(true)}
        onOpenKeys={() => setKeysOpen(true)}
        onPaletteOpenChange={setPaletteOpen}
        onSignOut={() => {
          void handleSignOut();
        }}
        paletteSources={paletteSources}
        watermark={watermark && periodText(watermark)}
        pathname={pathname}
        shownPathname={shownPathname}
        user={user}
      >
        <Outlet />
      </AppShell>
      <AccountDialog onOpenChange={setAccountOpen} open={accountOpen} principal={principal} />
      <ApiKeysDialog onOpenChange={setKeysOpen} open={keysOpen} />
    </>
  );
}
