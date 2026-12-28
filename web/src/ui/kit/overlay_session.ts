import { useLayoutEffect, useState } from "react";

// Base UI skips entry for a root mounted open. Keep the keyed session alive through
// dismissal and let its owner drop the target only after the portal has closed.
export function useOverlaySession(onClosed: () => void) {
  const [open, onOpenChange] = useState(false);
  useLayoutEffect(() => onOpenChange(true), []);
  return { open, onOpenChange, onClosed };
}

// Controlled targets stop authorizing actions immediately. Only the presentation
// keeps its last value until onClosed, never the mutation or request handler.
export function useOverlayTarget<T>(target: T | null | undefined) {
  const [shown, setShown] = useState(target ?? null);
  if (target != null && target !== shown) setShown(target);
  return { shown, onClosed: () => setShown(null) };
}
