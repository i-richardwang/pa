import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  Outlet,
  redirect,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { type ReactElement, useCallback, useMemo, useState } from "react";
import { AccountDialog, ApiKeysDialog } from "#/features/auth";
import {
  artifactsQueryOptions,
  boardsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  orgDirectoryQueryOptions,
  sessionQueryOptions,
  visibleTermsQueryOptions,
  personalMetricsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { AppShell, type PaletteSources, SHELL_PATHS, type ShellUser } from "#/ui/index";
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
  component: AppLayout,
});

/** List pages own a fixed control bar and scroll their body themselves. */
const LIST_CHROME_PATHS = new Set<string>([
  SHELL_PATHS.boards,
  SHELL_PATHS.units,
  SHELL_PATHS.admin,
]);

function AppLayout(): ReactElement | null {
  const routeContext = Route.useRouteContext();
  const router = useRouter();
  const queryClient = useQueryClient();
  const pathname = useRouterState({ select: (state) => state.location.pathname });

  const sessionQuery = useQuery(sessionQueryOptions);
  const session = sessionQuery.data ?? routeContext.session;
  const principal = session.principal;

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [keysOpen, setKeysOpen] = useState(false);

  const viewsQuery = useQuery({ ...officialViewsQueryOptions, enabled: paletteOpen });
  const unitsQuery = useQuery({ ...certifiedUnitsQueryOptions, enabled: paletteOpen });
  const boardsQuery = useQuery(boardsQueryOptions());
  const workspace = useQuery(workspaceQueryOptions);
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
    try {
      if (session.authEnabled) {
        await fetch("/api/auth/sign-out", { method: "POST", credentials: "include" });
      }
    } finally {
      queryClient.clear();
      void router.navigate({ href: "/login", replace: true });
    }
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
      }),
    };
  }, [
    paletteOpen,
    personal.data,
    terms.data,
    personal.isPending,
    terms.isPending,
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

  const user: ShellUser = {
    name: principal.name,
    email: principal.email,
    role: principal.role,
    isAdmin: principal.role === "admin",
  };

  return (
    <>
      <AppShell
        listChrome={LIST_CHROME_PATHS.has(pathname)}
        onNavigate={navigate}
        onOpenAccount={() => setAccountOpen(true)}
        onOpenKeys={() => setKeysOpen(true)}
        onPaletteOpenChange={setPaletteOpen}
        onSignOut={() => {
          void handleSignOut();
        }}
        paletteSources={paletteSources}
        watermark={workspace.data?.sources
          .flatMap((s) => (s.watermark ? [s.watermark] : []))
          .sort()
          .at(-1)}
        pathname={pathname}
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
