import { type RefObject, useLayoutEffect } from "react";
import { shortcutHeard } from "#/ui/primitives/index";

// Presentation and card previews stay in place to retain their view and scroll position.
// Inert only sibling branches inside the shell, leaving portals for dialogs and menus available.
export function isolateWorkspace(page: HTMLElement) {
  const shell = page.closest(".cromma-shell");
  if (!shell) return;
  const paused: HTMLElement[] = [];
  page.dataset.workspaceExclusive = "";
  for (let node = page; node !== shell && node.parentElement; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert) continue;
      sibling.inert = true;
      paused.push(sibling);
    }
  }
  return () => {
    delete page.dataset.workspaceExclusive;
    for (const sibling of paused) sibling.inert = false;
  };
}

export function useExclusivePage(root: RefObject<HTMLElement | null>, active: boolean) {
  useLayoutEffect(() => {
    if (active && root.current) return isolateWorkspace(root.current);
  }, [root, active]);
}

// Presentation occupies the whole shell. A covering assistant owns only the workspace,
// so navigation commands (including search) remain available in that case.
function exclusive() {
  return document.querySelector("[data-workspace-exclusive]") !== null;
}

export function shellShortcut(event: KeyboardEvent): boolean {
  return shortcutHeard(event, false) && !exclusive();
}

export function escapeOwner(event: KeyboardEvent): "page" | "assistant" | undefined {
  if (event.key !== "Escape" || !shortcutHeard(event, false)) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('[role="dialog"], [role="alertdialog"]')) return;
  if (exclusive()) return "page";
  if (
    document.querySelector('[data-presentation="expanded"], [data-presentation="cover"]') ||
    target?.closest('[data-presentation], [data-assistant-toggle][aria-expanded="true"]')
  )
    return "assistant";
  if (!target?.closest("aside")) return "page";
}
