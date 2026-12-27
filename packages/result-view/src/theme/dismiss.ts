import { type RefObject, useEffect, useRef } from "react";

type PressEvent = { target?: unknown };
type PressHandler = (event: PressEvent) => void;

export type PressHost = {
  addEventListener(type: "mousedown", handler: PressHandler): void;
  removeEventListener(type: "mousedown", handler: PressHandler): void;
};

export function watchOutsidePress(
  host: PressHost,
  within: () => { contains(node: Node): boolean } | null,
  onPress: () => void,
): () => void {
  const handle: PressHandler = (event) => {
    if (!within()?.contains(event.target as Node)) onPress();
  };
  host.addEventListener("mousedown", handle);
  return () => host.removeEventListener("mousedown", handle);
}

export function useOutsidePress(
  active: boolean,
  within: RefObject<HTMLElement | null>,
  onPress: () => void,
): void {
  const latest = useRef(onPress);
  latest.current = onPress;
  useEffect(() => {
    if (!active) return;
    return watchOutsidePress(
      document,
      () => within.current,
      () => latest.current(),
    );
  }, [active, within]);
}

/** What a card opens over itself, the innermost first. */
const LAYERS = ["inline", "popup", "readout", "highlight", "fullscreen"] as const;
type LayerKind = (typeof LAYERS)[number];

export type EscapeLayer<E = Element> = {
  kind: LayerKind;
  element: () => E | null;
  close: (event: KeyboardEvent) => void;
};

/**
 * The layer one Escape closes: the innermost open one, and of two alike the one opened last. While
 * focus is in a dialog, only what that dialog holds can answer.
 */
export function innermostLayer<E>(
  open: readonly EscapeLayer<E>[],
  dialog: { contains(element: E | null): boolean } | null,
): EscapeLayer<E> | undefined {
  const reachable = open.filter((layer) => !dialog || dialog.contains(layer.element()));
  const kind = LAYERS.find((each) => reachable.some((layer) => layer.kind === each));
  return reachable.findLast((layer) => layer.kind === kind);
}

const open = new Set<EscapeLayer>();

/** The dialog holding focus. A notice may call itself a dialog too, but it never takes focus. */
export function focusedDialog(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest('[role="dialog"], [role="alertdialog"]') : null;
}

function onKeyDown(event: KeyboardEvent): void {
  if (event.key !== "Escape" || event.isComposing) return;
  // A populated search owns the first Escape. Leave it to its input method or clear handler.
  if (
    event.target instanceof HTMLInputElement &&
    event.target.value &&
    event.target.closest(".pa-card-search")
  )
    return;
  const layer = innermostLayer([...open], focusedDialog(event.target));
  if (!layer) return;
  // 在捕获阶段截下：这一下只关一层，卡片外同样监听 Escape 的界面不再响应。
  event.stopPropagation();
  layer.close(event);
}

/** Puts a layer on the card's one Escape stack for as long as it is open. */
export function useEscapeLayer(
  kind: LayerKind,
  active: boolean,
  element: RefObject<Element | null>,
  close: (event: KeyboardEvent) => void,
): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!active) return;
    const layer: EscapeLayer = {
      kind,
      element: () => element.current,
      close: (event) => latest.current(event),
    };
    if (open.size === 0) document.addEventListener("keydown", onKeyDown, true);
    open.add(layer);
    return () => {
      open.delete(layer);
      if (open.size === 0) document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [kind, active, element]);
}
