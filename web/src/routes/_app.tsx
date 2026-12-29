import type { SessionInfo } from "@pa/server/console-protocol";
import { periodText } from "@pa/kernel/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createFileRoute,
  type ErrorComponentProps,
  Outlet,
  redirect,
  useBlocker,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountDialog, ApiKeysDialog } from "#/features/auth";
import { flushSync } from "react-dom";
import { CreateBoard, CreateBoardDialog, isBoardScope } from "#/features/boards";
import { type ExploreSearch, exploreTarget } from "#/features/explore";
import {
  artifactsQueryOptions,
  boardsQueryOptions,
  certifiedUnitsQueryOptions,
  officialViewsQueryOptions,
  personalMetricsQueryOptions,
  sessionQueryOptions,
  agentConfigQueryOptions,
  visibleTermsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { AgentCopilotProvider, useAgentCopilot } from "#/shared/agent/copilot_context";
import { useWorkspaceLayout, type WorkspaceNavState } from "#/shared/agent/use_workspace_layout";
import { DraftOwner, type PageDraft } from "#/shared/page_draft";
import { VisitHistory } from "#/shared/visit_history";
import { AgentWorkspace } from "#/shared/agent/AgentWorkspace";
import {
  AppShell,
  ConfirmDialog,
  PageFailure,
  type PaletteSources,
  SHELL_PATHS,
  type ShellUser,
  toastManager,
  buildPaletteSources,
} from "#/ui/index";

declare module "@tanstack/react-router" {
  interface HistoryState extends WorkspaceNavState {
    exploreTab?: "saved";
    continueChat?: string;
  }
}

export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const session = await context.queryClient.ensureQueryData(sessionQueryOptions);
    if (!session.principal) {
      const target = location.href || SHELL_PATHS.boards;
      throw redirect({
        href: `/login?${new URLSearchParams({ redirect: target }).toString()}`,
        replace: true,
      });
    }
    return { session };
  },
  loader: ({ context }) => context.queryClient.prefetchQuery(agentConfigQueryOptions),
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

function AppRoute() {
  const { session: initial } = Route.useRouteContext();
  const { data: session = initial } = useQuery(sessionQueryOptions);
  const queryClient = useQueryClient();
  const router = useRouter();
  const [signedOut, setSignedOut] = useState(false);
  const active = !signedOut && !!session.principal;

  // End the whole workspace before clearing its cache. Mounted observers would refetch it.
  useEffect(() => {
    if (active) return;
    queryClient.clear();
    const redirect = signedOut ? undefined : router.state.location.href;
    void router.navigate({ to: "/login", search: { redirect }, replace: true });
  }, [active, queryClient, router, signedOut]);

  return active ? <Workspace session={session} onSignedOut={() => setSignedOut(true)} /> : null;
}

type WorkspaceProps = { session: SessionInfo; onSignedOut: () => void };

/** Holds the conversation above every page, so that it outlives going from one to another. */
function Workspace(props: WorkspaceProps): ReactElement {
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
  const continueChat = useRouterState({
    select: (state) => state.location.state.continueChat,
  });
  const onChatChange = useCallback(
    (id: string | undefined, replace: boolean, fromId?: string) => {
      const currentPath = router.state.location.pathname.replace(/\/$/, "");
      if (replace && currentPath !== chatHref(fromId)) return;
      void router.navigate({ href: chatHref(id), replace });
    },
    [router],
  );
  return (
    <AgentCopilotProvider
      enabled={config.data?.agent_enabled === true}
      chatId={chatId}
      continueChat={continueChat}
      onChatChange={onChatChange}
    >
      <AppLayout {...props} isChat={chatId !== undefined} />
    </AgentCopilotProvider>
  );
}

function chatHref(id?: string) {
  return id ? `/chat/${encodeURIComponent(id)}` : "/chat";
}

function AppLayout({
  isChat,
  session,
  onSignedOut,
}: WorkspaceProps & { isChat: boolean }): ReactElement | null {
  const copilot = useAgentCopilot();
  const router = useRouter();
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

  const principal = session.principal;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { drafts, requestLeave, confirmation } = useLeaveGuard();
  const [creatingAt, setCreatingAt] = useState<string>();
  const visit = useRouterState({
    select: (state) => state.location.state.__TSR_key,
  });
  if (creatingAt && creatingAt !== visit) setCreatingAt(undefined);
  const createBoard = useCallback(
    () => setCreatingAt(router.state.location.state.__TSR_key),
    [router],
  );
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
      const source = router.state.resolvedLocation ?? router.state.location;
      const { boardList, __TSR_key: sourceVisit } = source.state;
      void router.navigate({
        href: path,
        state: state?.exploreOrigin ? { ...state, sourceVisit, boardList } : state,
      });
    },
    [router],
  );

  const handleSignOut = useCallback(async () => {
    if (!(await requestLeave())) return;
    if (session.authMode) {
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
    onSignedOut();
  }, [onSignedOut, session.authMode, requestLeave]);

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

  const location = useRouterState({
    select: (state) => state.resolvedLocation ?? state.location,
  });
  const { enabled, isRunning, toggleCopilot, focusComposer } = copilot;
  const { workspaceRef, bounds, presentation, finished, openObject, toggleExpanded, mounted } =
    useWorkspaceLayout(copilot, isChat, navigate, location.href, location.state.restoreCover);
  const chat = chatHref(copilot.sessionId);
  const goTo = useCallback(
    (path: string) => {
      if (path === "/chat" && !copilot.sessionId) {
        void router.navigate({ to: "/chat", state: { continueChat: copilot.slotKey } });
      } else navigate(path === "/chat" ? chat : path);
    },
    [chat, copilot.sessionId, copilot.slotKey, navigate, router],
  );
  if (!principal) return null;

  const user: ShellUser = {
    name: principal.name,
    email: principal.email,
    role: principal.role,
    isAdmin: principal.role === "admin",
  };

  return (
    <DraftOwner value={drafts}>
      <AppShell
        aside={
          mounted ? (
            <AgentWorkspace
              presentation={presentation}
              bounds={bounds}
              onNavigate={openObject}
              onToggleExpand={toggleExpanded}
            />
          ) : null
        }
        copilot={
          enabled
            ? {
                workspaceRef,
                chatHref: chat,
                presentation,
                running: isRunning,
                finished,
                onToggle: isChat || presentation === "expanded" ? focusComposer : toggleCopilot,
              }
            : undefined
        }
        listChrome={LIST_CHROME_PATHS.has(shownPathname) || shownPathname.startsWith("/admin/")}
        tabbed={
          shownPathname === SHELL_PATHS.units ||
          (shownPathname === SHELL_PATHS.explore && !exploreHasTarget)
        }
        onNavigate={goTo}
        onCreateBoard={createBoard}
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
        <VisitHistory key={principal.userId}>
          <CreateBoard value={createBoard}>
            <Outlet />
          </CreateBoard>
        </VisitHistory>
      </AppShell>
      {confirmation}
      <CreateBoardDialog
        open={creatingAt !== undefined}
        onOpenChange={() => setCreatingAt(undefined)}
        onCreated={(board) => {
          // Release only the completed form before asking the underlying editor to leave.
          flushSync(() => setCreatingAt(undefined));
          const scope = router.state.location.search.scope;
          const boardList =
            shownPathname === SHELL_PATHS.boards
              ? { visit, scope: isBoardScope(scope) ? scope : undefined }
              : undefined;
          const open = () =>
            void router.navigate({
              to: "/boards/$boardId",
              params: { boardId: board.id },
              state: { boardList },
            });
          if (!drafts.size) return open();
          const notice = toastManager.add({
            type: "success",
            title: `已创建「${board.title}」`,
            description: "当前编辑已保留，可从看板列表打开新内容。",
            actionProps: {
              children: "打开",
              onClick: () => {
                toastManager.close(notice);
                open();
              },
            },
          });
        }}
      />
      <AccountDialog onOpenChange={setAccountOpen} open={accountOpen} principal={principal} />
      <ApiKeysDialog onOpenChange={setKeysOpen} open={keysOpen} />
    </DraftOwner>
  );
}

function useLeaveGuard() {
  const [drafts] = useState(() => new Set<PageDraft>());
  const [answer, setAnswer] = useState<(leave: boolean) => void>();
  const deciding = useRef(false);
  const requestLeave = useCallback(async () => {
    if (deciding.current) return false;
    if (!drafts.size) return true;
    deciding.current = true;
    try {
      const active = [...drafts];
      if (active.some((draft) => draft.busy)) return false;
      for (const draft of active) {
        if (await draft.save?.()) continue;
        return await new Promise<boolean>((resolve) => setAnswer(() => resolve));
      }
      return true;
    } finally {
      deciding.current = false;
    }
  }, [drafts]);
  useBlocker({
    shouldBlockFn: useCallback(async () => !(await requestLeave()), [requestLeave]),
    enableBeforeUnload: useCallback(() => drafts.size > 0, [drafts]),
  });
  function finish(leave: boolean) {
    setAnswer(undefined);
    answer?.(leave);
  }
  const confirmation = answer ? (
    <ConfirmDialog
      open
      title="放弃未保存的修改？"
      description="离开后将丢失本页未保存的修改。已保存的内容不受影响。"
      confirmLabel="放弃并离开"
      variant="danger"
      onConfirm={() => finish(true)}
      onOpenChange={(open) => {
        if (!open) finish(false);
      }}
    />
  ) : null;
  return { drafts, requestLeave, confirmation };
}
