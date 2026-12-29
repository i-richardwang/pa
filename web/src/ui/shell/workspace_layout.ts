import { useLayoutEffect, useState } from "react";
import { flushSync } from "react-dom";

export type AssistantPresentation = "hidden" | "full" | "expanded" | "docked" | "cover";

export const WORKSPACE_GAP = 6;
const PAGE = { min: 352, preferred: 520 };
export const ASSISTANT = { compact: 320, min: 360, initial: 420, max: 600 };

export const WORKSPACE_MIN = PAGE.min + WORKSPACE_GAP + ASSISTANT.compact;

// Leave reading room by default. An explicit resize can use the page's compact layout.
export function assistantBounds(width: number) {
  if (width < WORKSPACE_MIN) return null;
  const space = Math.floor(width) - WORKSPACE_GAP;
  const max = Math.min(ASSISTANT.max, space - PAGE.min);
  const min = Math.min(ASSISTANT.min, max);
  const initial = Math.min(max, ASSISTANT.initial, Math.max(min, space - PAGE.preferred));
  return { min, initial, max };
}

// The workspace excludes navigation and contains both panes. Opening either cannot resize it.
export function useWorkspaceBounds() {
  const [workspace, workspaceRef] = useState<HTMLDivElement | null>(null);
  const [bounds, setBounds] = useState<ReturnType<typeof assistantBounds>>(ASSISTANT);
  useLayoutEffect(() => {
    if (!workspace || typeof ResizeObserver === "undefined") return;
    let measured = assistantBounds(workspace.clientWidth);
    setBounds(measured);
    const observer = new ResizeObserver(() => {
      const next = assistantBounds(workspace.clientWidth);
      if (measured?.max === next?.max && measured?.initial === next?.initial) return;
      measured = next;
      // Synchronize the panes with the shell before the resized frame paints.
      flushSync(() => setBounds(next));
    });
    observer.observe(workspace);
    return () => observer.disconnect();
  }, [workspace]);
  return { workspaceRef, bounds };
}
