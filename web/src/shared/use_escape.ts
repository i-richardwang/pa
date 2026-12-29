import { useEffect, useEffectEvent } from "react";
import { escapeOwner } from "#/ui/index";

/** Inner controls get first refusal. A workspace Escape can change only one layer. */
export function useEscape(
  active: boolean,
  onEscape: () => void,
  owner: "page" | "assistant" = "page",
): void {
  const close = useEffectEvent(onEscape);
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (escapeOwner(event) !== owner) return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, owner]);
}
