import { type RefObject, useLayoutEffect } from "react";
import type { CardHost } from "../card_host.ts";
import { focusedDialog } from "./dismiss.ts";

export const TAB_STOPS =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Where Tab goes when it would leave `root`; `undefined` while the browser's own order serves. */
function wrapTarget(root: HTMLElement, backwards: boolean): HTMLElement | undefined {
  const at = document.activeElement;
  const dialog = focusedDialog(at);
  // 焦点在卡片之外打开的对话框里时，由那个对话框管。
  if (dialog && !dialog.contains(root) && !root.contains(dialog)) return undefined;
  const stops = root.querySelectorAll<HTMLElement>(TAB_STOPS);
  const first = stops[0] ?? root;
  const last = stops[stops.length - 1] ?? root;
  if (backwards) return at === first || at === root || !root.contains(at) ? last : undefined;
  return at === last || !root.contains(at) ? first : undefined;
}

/**
 * Makes an element that already covers the page behave as a modal one: focus moves in, stays in and
 * goes back to where it was, and the page behind does not scroll.
 */
export function useModalSurface(
  active: boolean,
  root: RefObject<HTMLElement | null>,
  isolate: CardHost["isolatePreview"],
): void {
  useLayoutEffect(() => {
    const surface = root.current;
    if (!active || !surface) return;
    const opener = document.activeElement;
    surface.focus({ preventScroll: true });
    const release = isolate?.(surface);
    const page = document.body.style;
    const overflow = page.overflow;
    page.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Tab") return;
      const target = wrapTarget(surface, event.shiftKey);
      if (!target) return;
      event.preventDefault();
      target.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      page.overflow = overflow;
      const leaving = document.activeElement;
      release?.();
      // React restores the pre-commit selection after layout cleanup. Hand focus
      // back once that is done, unless another surface has already claimed it.
      queueMicrotask(() => {
        if (document.activeElement !== leaving && document.activeElement !== document.body) return;
        if (opener instanceof HTMLElement && opener.isConnected)
          opener.focus({ preventScroll: true });
      });
    };
  }, [active, root, isolate]);
}
