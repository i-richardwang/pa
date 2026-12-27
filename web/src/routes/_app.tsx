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
import {
  artifactsQueryOptions,
  boardsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  orgDirectoryQueryOptions,
  personalMetricsQueryOptions,
  queryKeys,
  queryRoots,
  sessionQueryOptions,
  studioContextQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { AgentCopilotProvider, useAgentCopilot } from "#/shared/agent/copilot_context";
import { GlobalCopilotDrawer } from "#/shared/agent/GlobalCopilotDrawer";
import {
  AppShell,
  PageFailure,
  type PaletteSources,
  SHELL_PATHS,
  type ShellUser,
  toastManager,
} from "#/ui/index";
import { buildPaletteSources } from "#/ui/shell/palette_sources";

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
  SHELL_PATHS.studio,
  SHELL_PATHS.units,
  SHELL_PATHS.admin,
  SHELL_PATHS.terms,
  SHELL_PATHS.views,
  SHELL_PATHS.sources,
]);

/** Holds the conversation above every page, so that it outlives going from one to another. */
function AppRoute(): ReactElement {
  const studio = useQuery(studioContextQueryOptions);
  return (
    <AgentCopilotProvider enabled={studio.data?.agent_enabled === true}>
      <AppLayout />
    </AgentCopilotProvider>
  );
}

function AppLayout(): ReactElement | null {
  const copilot = useAgentCopilot();
  const routeContext = Route.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const shownPathname = useRouterState({
    // An index route ends in a slash that its address does not have.
    select: (state) => state.matches.at(-1)?.pathname.replace(/(.)\/$/, "$1") ?? pathname,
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
  const directoryQuery = useQuery({ ...orgDirectoryQueryOptions, enabled: accountOpen });

  const navigate = useCallback(
    (path: string) => {
      void router.navigate({ href: path });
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

  if (!principal) return null;

  // The studio shows the conversation itself, so asking for it there means its composer.
  const inStudio = shownPathname === SHELL_PATHS.studio;
  const { enabled, open, isRunning, toggleCopilot, focusComposer } = copilot;

  const user: ShellUser = {
    name: principal.name,
    email: principal.email,
    role: principal.role,
    isAdmin: principal.role === "admin",
  };

  return (
    <>
      <AppShell
        aside={enabled && open && !inStudio ? <GlobalCopilotDrawer onNavigate={navigate} /> : null}
        copilot={
          enabled
            ? {
                open: open && !inStudio,
                running: isRunning,
                onPage: inStudio,
                onToggle: inStudio ? focusComposer : toggleCopilot,
              }
            : undefined
        }
        listChrome={LIST_CHROME_PATHS.has(shownPathname) || shownPathname.startsWith("/admin/")}
        tabbed={shownPathname === SHELL_PATHS.units || shownPathname === SHELL_PATHS.views}
        onNavigate={navigate}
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
      <AccountDialog
        onOpenChange={setAccountOpen}
        open={accountOpen}
        orgDirectory={directoryQuery.data}
        principal={principal}
      />
      <ApiKeysDialog onOpenChange={setKeysOpen} open={keysOpen} />
    </>
  );
}
