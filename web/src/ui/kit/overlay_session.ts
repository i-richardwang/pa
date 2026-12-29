import { useLayoutEffect, useState } from "react";

// For controlled fields that must live above the portal (e.g. the command palette).
// Reset before the first render of a new opening or a different subject, never on exit.
export function useOverlayDraft<T>(session: boolean | string | undefined, initial: T) {
  const [previous, setPrevious] = useState(session);
  const [value, setValue] = useState(initial);
  if (previous !== session) {
    setPrevious(session);
    if (session) setValue(() => initial);
  }
  return [value, setValue] as const;
}

// Controlled targets stop authorizing actions immediately. Only the presentation
// keeps its last value until onClosed, never the mutation or request handler.
export function useOverlayTarget<T>(target: T | null | undefined, active = target != null) {
  const current = target ?? null;
  const [retained, setRetained] = useState<T | null>(null);
  useLayoutEffect(() => {
    if (active) setRetained(() => current);
  }, [active, current]);
  return {
    shown: active ? current : retained,
    ready: retained != null,
    onClosed: () => setRetained(null),
  };
}

// Lazily mounted editors need one closed commit for Base UI to play their entry.
// Only the caller's target can open them. The exit callback releases presentation only.
export function useObjectOverlay<T>(target: T | null | undefined, close: () => void) {
  const { shown, ready, onClosed } = useOverlayTarget(target);
  return {
    shown,
    overlay: {
      open: ready && target != null,
      onOpenChange: (next: boolean) => {
        if (!next) close();
      },
      onClosed,
    },
  };
}
