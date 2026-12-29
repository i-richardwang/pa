import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { AgentCopilot } from "./copilot_context";

const PANEL = {
  threshold: 960,
  gap: 6,
  pageMin: 520,
  bounds: { min: 360, initial: 420, max: 600 },
} as const;

export const AGENT_PANEL_BOUNDS = PANEL.bounds;

export type WorkspaceNavState = {
  chatOrigin?: string;
  exploreOrigin?: { label: "对话" | "看板" | "上页"; href: string };
  restoreDock?: boolean;
  copilotNav?: { kind: "expand" | "dock" | "object"; token: number; slotKey?: string };
};

export function agentBounds(width: number | null) {
  if (width === null) return PANEL.bounds;
  if (width < PANEL.threshold) return null;
  return {
    ...PANEL.bounds,
    max: Math.max(
      PANEL.bounds.min,
      Math.min(PANEL.bounds.max, Math.floor(width) - PANEL.gap - PANEL.pageMin),
    ),
  };
}

/** Navigation intents ride in history state and take effect only once the route commits. */
export function useWorkspaceLayout(
  copilot: AgentCopilot,
  isChat: boolean,
  navigate: (href: string, state?: WorkspaceNavState) => void,
  navState?: WorkspaceNavState,
  currentHref?: string,
) {
  const { enabled, open, isRunning, focusComposer, showSidebar, slotKey } = copilot;
  const [workspace, workspaceRef] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const node = workspace;
    if (!node || typeof ResizeObserver === "undefined") return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [workspace]);
  const bounds = agentBounds(width);
  const overlay = bounds === null;
  const origin = isChat ? navState?.chatOrigin : undefined;
  const nav = navState?.copilotNav;
  const nextToken = useRef(0);
  const minted = useRef(new Set<number>());
  const wasChat = useRef(isChat);
  const onCommit = useEffectEvent(
    (nowChat: boolean, committedNav: WorkspaceNavState["copilotNav"]) => {
      const committedKind =
        committedNav && minted.current.delete(committedNav.token) ? committedNav.kind : undefined;
      if (!wasChat.current && nowChat) {
        if (committedKind === "expand") focusComposer();
      } else if (wasChat.current && !nowChat) {
        const busy = !!(
          copilot.turns.length ||
          copilot.isRunningHere ||
          copilot.draft.trim() ||
          copilot.mentions.length
        );
        showSidebar(committedKind === "dock" || (!overlay && (committedKind === "object" || busy)));
        if (committedKind === "dock") focusComposer();
      } else if (!nowChat && committedKind === "object") {
        showSidebar(!overlay);
      }
      wasChat.current = nowChat;
    },
  );
  useLayoutEffect(() => {
    onCommit(isChat, nav);
  }, [isChat, nav]);
  useLayoutEffect(() => {
    if (navState?.restoreDock && enabled && !isChat) showSidebar(true);
  }, [navState?.restoreDock, enabled, isChat, showSidebar]);
  const presentation = !enabled ? "hidden" : isChat ? "full" : open ? "docked" : "hidden";
  const [mounted, setMounted] = useState(false);
  const [finished, setFinished] = useState(false);
  const running = useRef(isRunning);
  useLayoutEffect(() => {
    if (presentation !== "hidden") setMounted(true);
    if (presentation !== "hidden" || isRunning) setFinished(false);
    else if (running.current) setFinished(true);
    running.current = isRunning;
  }, [presentation, isRunning]);

  const mint = useCallback((kind: "expand" | "dock" | "object", extra?: { slotKey?: string }) => {
    const token = ++nextToken.current;
    minted.current.add(token);
    return { kind, token, ...extra };
  }, []);

  const sessionId = copilot.sessionId;
  const openObject = useCallback(
    (path: string) => {
      const from: WorkspaceNavState["exploreOrigin"] =
        isChat && sessionId
          ? { label: "对话", href: `/chat/${encodeURIComponent(sessionId)}` }
          : currentHref && currentHref !== path
            ? { label: "上页", href: currentHref }
            : undefined;
      navigate(path, {
        copilotNav: mint("object"),
        ...(path.startsWith("/explore?") && { exploreOrigin: from }),
      });
    },
    [navigate, mint, sessionId, isChat, currentHref],
  );
  function expand(from: string, chat: string) {
    navigate(chat, { chatOrigin: from, copilotNav: mint("expand", { slotKey }) });
  }
  function dock(fallback: string) {
    navigate(origin ?? fallback, { copilotNav: mint("dock") });
  }
  return {
    workspaceRef,
    bounds,
    overlay,
    presentation,
    finished,
    openObject,
    expand,
    dock,
    hasOrigin: !!origin,
    mounted: enabled && (mounted || presentation !== "hidden"),
  } as const;
}
