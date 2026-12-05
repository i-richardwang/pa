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
  boardsQueryOptions,
  catalogQueryOptions,
  reportsQueryOptions,
  sessionQueryOptions,
} from "#/queries";
import {
  AppShell,
  type PaletteItem,
  type PaletteSources,
  SHELL_PATHS,
  type ShellUser,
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
  component: AppLayout,
});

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

  const catalogQuery = useQuery({
    ...catalogQueryOptions,
    enabled: paletteOpen || accountOpen,
  });
  const boardsQuery = useQuery({
    ...boardsQueryOptions(),
    enabled: paletteOpen,
  });
  const reportsQuery = useQuery({
    ...reportsQueryOptions(),
    enabled: paletteOpen,
  });

  const navigate = useCallback(
    (path: string) => {
      void router.navigate({ href: path });
    },
    [router],
  );

  const handleSignOut = useCallback(async () => {
    try {
      if (session.authEnabled) {
        await fetch("/api/auth/sign-out", {
          method: "POST",
          credentials: "include",
        });
      }
    } finally {
      queryClient.clear();
      void router.navigate({ href: "/login", replace: true });
    }
  }, [queryClient, router, session.authEnabled]);

  const handlePaletteSelect = useCallback(
    (item: PaletteItem) => {
      switch (item.kind) {
        case "action":
          if (item.path) navigate(item.path);
          return;
        case "nav":
          navigate(item.path);
          return;
        case "settings":
          if (item.tab === "keys") setKeysOpen(true);
          else setAccountOpen(true);
          return;
        case "board":
          navigate(`${SHELL_PATHS.boards}/${encodeURIComponent(item.id)}`);
          return;
        case "report":
          navigate(`${SHELL_PATHS.reports}/${encodeURIComponent(item.id)}`);
          return;
        case "analysis":
          navigate(`${SHELL_PATHS.explore}?from_run=${encodeURIComponent(item.id)}`);
          return;
        case "member":
          navigate(
            `${SHELL_PATHS.catalog}?tab=${item.memberKind === "dimension" ? "dimensions" : "metrics"}&item=${encodeURIComponent(item.name)}`,
          );
          return;
        case "metric_domain":
          navigate(`${SHELL_PATHS.catalog}?tab=metrics&item=${encodeURIComponent(item.id)}`);
          return;
        case "business_term":
          navigate(`${SHELL_PATHS.catalog}?tab=terms&item=${encodeURIComponent(item.id)}`);
          return;
      }
    },
    [navigate],
  );

  const paletteSources = useMemo<PaletteSources>(() => {
    if (!paletteOpen) return {};
    const catalog = catalogQuery.data;
    return {
      boards: boardsQuery.data
        ? boardsQuery.data.map((board) => ({ id: board.id, name: board.name }))
        : null,
      reports: reportsQuery.data
        ? reportsQuery.data.map((report) => ({ id: report.id, name: report.name }))
        : null,
      measures: catalog
        ? catalog.measures.map((measure) => ({ id: measure.id, title: measure.title }))
        : null,
      dimensions: catalog
        ? catalog.dimensions.map((dimension) => ({ id: dimension.id, title: dimension.title }))
        : null,
      metricDomains: catalog
        ? catalog.domains.map((domain) => ({ id: domain.id, title: domain.title, synonyms: [] }))
        : null,
      businessTerms: catalog
        ? catalog.business_terms.map((term) => ({
            id: term.id,
            canonicalTerm: term.name,
            aliases: term.aliases,
            definition: term.definition,
          }))
        : null,
      isLoading: catalogQuery.isPending || boardsQuery.isPending || reportsQuery.isPending,
    };
  }, [
    paletteOpen,
    boardsQuery.data,
    boardsQuery.isPending,
    reportsQuery.data,
    reportsQuery.isPending,
    catalogQuery.data,
    catalogQuery.isPending,
  ]);

  if (!principal) return null;

  const user: ShellUser = {
    name: principal.name,
    email: principal.email,
    role: principal.role,
    isAdmin: principal.role === "admin",
  };

  const listChrome =
    pathname === SHELL_PATHS.reports ||
    pathname === SHELL_PATHS.boards ||
    pathname === SHELL_PATHS.catalog ||
    pathname === SHELL_PATHS.admin;

  return (
    <>
      <AppShell
        listChrome={listChrome}
        onNavigate={navigate}
        onOpenAccount={() => setAccountOpen(true)}
        onOpenKeys={() => setKeysOpen(true)}
        onPaletteOpenChange={setPaletteOpen}
        onPaletteSelect={handlePaletteSelect}
        onSignOut={() => {
          void handleSignOut();
        }}
        paletteSources={paletteSources}
        pathname={pathname}
        user={user}
      >
        <Outlet />
      </AppShell>
      <AccountDialog
        catalog={catalogQuery.data}
        onOpenChange={setAccountOpen}
        open={accountOpen}
        principal={principal}
      />
      <ApiKeysDialog onOpenChange={setKeysOpen} open={keysOpen} />
    </>
  );
}
