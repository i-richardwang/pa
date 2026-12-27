import { isComposingKey } from "#/ui/index";
import { useEffect, useRef } from "react";

/**
 * Esc for a state of the page itself, the outermost thing it can close. Popups, dialogs and the
 * layers of a card stop the event or mark it handled; a dialog or side panel answers for its own focus.
 */
export function useEscape(active: boolean, onEscape: () => void): void {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isComposingKey(event)) return;
      const { target } = event;
      if (
        target instanceof Element &&
        target.closest('aside, [role="dialog"], [role="alertdialog"]')
      )
        return;
      latest.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);
}
