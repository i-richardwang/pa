import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { AgentCopilot } from "./copilot_context";

const PANEL = {
  threshold: 960,
  gap: 6,
  pageMin: 520,
  bounds: { min: 360, initial: 420, max: 600 },
} as const;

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

/** Only a committed departure from the full page can change the dock preference automatically. */
export function useWorkspaceLayout(
  copilot: AgentCopilot,
  isChat: boolean,
  navigate: (href: string) => void,
) {
  const { enabled, open, isRunning, focusComposer, showSidebar } = copilot;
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
  const [origin, setOrigin] = useState<string>();
  const leaving = useRef<"dock" | "object" | undefined>(undefined);
  const wasChat = useRef(isChat);
  const leaveChat = useEffectEvent(() => {
    const busy = !!(
      copilot.turns.length ||
      copilot.isRunningHere ||
      copilot.draft.trim() ||
      copilot.mentions.length
    );
    showSidebar(leaving.current === "dock" || (!overlay && (leaving.current === "object" || busy)));
    leaving.current = undefined;
    setOrigin(undefined);
  });
  useLayoutEffect(() => {
    if (wasChat.current && !isChat) leaveChat();
    wasChat.current = isChat;
  }, [isChat]);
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

  const openObject = useCallback(
    (path: string) => {
      if (isChat) leaving.current = "object";
      else showSidebar(!overlay);
      navigate(path);
    },
    [isChat, overlay, navigate, showSidebar],
  );
  function expand(from: string, chat: string) {
    setOrigin(from);
    focusComposer();
    navigate(chat);
  }
  function dock(fallback: string) {
    leaving.current = "dock";
    focusComposer();
    navigate(origin ?? fallback);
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
