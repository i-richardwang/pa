import { useEffect, useRef, type RefObject } from "react";

export type DismissEvent = { type: string; key?: string; target?: unknown };

type DismissHandler = (event: DismissEvent) => void;

export type DismissHost = {
  addEventListener(type: string, handler: DismissHandler): void;
  removeEventListener(type: string, handler: DismissHandler): void;
};

function dismisses(event: DismissEvent, within: { contains(node: Node): boolean } | null): boolean {
  if (event.type === "keydown") return event.key === "Escape";
  return !within?.contains(event.target as Node);
}

export function watchDismiss(
  host: DismissHost,
  within: () => { contains(node: Node): boolean } | null,
  onDismiss: () => void,
): () => void {
  const handle: DismissHandler = (event) => {
    if (dismisses(event, within())) onDismiss();
  };
  host.addEventListener("keydown", handle);
  host.addEventListener("mousedown", handle);
  return () => {
    host.removeEventListener("keydown", handle);
    host.removeEventListener("mousedown", handle);
  };
}

export function useDismiss(
  active: boolean,
  within: RefObject<HTMLElement | null>,
  onDismiss: () => void,
): void {
  const latest = useRef(onDismiss);
  latest.current = onDismiss;
  useEffect(() => {
    if (!active || typeof document === "undefined") return;
    return watchDismiss(
      document,
      () => within.current,
      () => latest.current(),
    );
  }, [active, within]);
}
