import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { type AssistantPresentation, useWorkspaceBounds } from "#/ui/index";
import type { AgentCopilot } from "./copilot_context";

export type WorkspaceNavState = {
  exploreOrigin?:
    | { kind: "chat" | "board" | "metric"; href: string }
    | { kind: "page"; href: string; fromCover: boolean };
  restoreCover?: boolean;
};

function presentationFor(
  { enabled, open }: Pick<AgentCopilot, "enabled" | "open">,
  isChat: boolean,
  canDock: boolean,
  expanded: boolean,
): AssistantPresentation {
  if (!enabled) return "hidden";
  if (isChat) return "full";
  if (!open) return "hidden";
  if (!canDock) return "cover";
  return expanded ? "expanded" : "docked";
}

export function useWorkspaceLayout(
  copilot: AgentCopilot,
  isChat: boolean,
  navigate: (href: string, state?: WorkspaceNavState) => void,
  currentHref: string,
  restoreCover = false,
) {
  const { enabled, open, isRunning, showSidebar, sessionId } = copilot;
  const { workspaceRef, bounds } = useWorkspaceBounds();
  const canDock = bounds !== null;
  const [expanded, setExpanded] = useState(false);
  const previous = useRef({ chat: isChat, href: currentHref });
  // Only a committed change of destination can displace the conversation.
  const onCommit = useEffectEvent((chat: boolean, href: string) => {
    const last = previous.current;
    previous.current = { chat, href };
    if (chat === last.chat && href === last.href) return;
    setExpanded(false);
    if (chat) {
      if (open) showSidebar(false, "navigation");
    } else if (last.chat) {
      const active = !!(
        copilot.turns.length ||
        copilot.isRunningHere ||
        copilot.draft.trim() ||
        copilot.mentions.length
      );
      showSidebar(canDock && active, "navigation");
    } else if (!canDock) {
      if (open) showSidebar(false, "navigation");
      else if (restoreCover && copilot.sidebarSource === "navigation")
        showSidebar(true, "navigation");
    }
  });
  useLayoutEffect(() => {
    onCommit(isChat, currentHref);
  }, [isChat, currentHref]);

  const presentation = presentationFor(copilot, isChat, canDock, expanded);
  if (expanded && presentation !== "expanded") setExpanded(false);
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
      if (path === currentHref) {
        setExpanded(false);
        if (!canDock) showSidebar(false, "navigation");
        return;
      }
      const from: WorkspaceNavState["exploreOrigin"] =
        isChat && sessionId
          ? { kind: "chat", href: `/chat/${encodeURIComponent(sessionId)}` }
          : { kind: "page", href: currentHref, fromCover: !canDock };
      navigate(path, path.startsWith("/explore?") ? { exploreOrigin: from } : undefined);
    },
    [navigate, sessionId, isChat, currentHref, canDock, showSidebar],
  );
  return {
    workspaceRef,
    bounds,
    presentation,
    finished,
    openObject,
    toggleExpanded: () => setExpanded((value) => !value),
    mounted: enabled && (mounted || presentation !== "hidden"),
  } as const;
}
