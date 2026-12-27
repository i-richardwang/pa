import { type RefObject, useCallback, useLayoutEffect, useRef } from "react";

type Position = { scroll: number; figure?: { id: string; offset: number } };

/** The reader, editor and full-screen report have different heights. Keep a visible figure
 * in place across that change. Plain text shares the same paragraph rhythm in both modes. */
export function useReportPosition(
  root: RefObject<HTMLElement | null>,
  mode: "read" | "edit" | "present",
) {
  const pending = useRef<Position | null>(null);
  const remember = useCallback(() => {
    const panel = root.current;
    if (!panel) return;
    const scroll = panel.scrollTop;
    pending.current = { scroll };
    if (scroll <= 0) return;
    const top = panel.getBoundingClientRect().top;
    for (const figure of panel.querySelectorAll<HTMLElement>(
      'section[data-content-kind="artifact"]',
    )) {
      const box = figure.getBoundingClientRect();
      if (box.bottom <= top || box.top >= top + panel.clientHeight) continue;
      pending.current.figure = { id: figure.id, offset: box.top - top };
      break;
    }
  }, [root]);
  const restore = useCallback(() => {
    const panel = root.current;
    const position = pending.current;
    if (!panel || !position) return;
    pending.current = null;
    const { figure, scroll } = position;
    const target = figure && document.getElementById(figure.id);
    const top = panel.getBoundingClientRect().top;
    panel.scrollTop =
      figure && target && panel.contains(target)
        ? panel.scrollTop + target.getBoundingClientRect().top - top - figure.offset
        : scroll;
    return panel.scrollTop > 0 ? top : undefined;
  }, [root]);
  useLayoutEffect(() => {
    // Tiptap mounts asynchronously. Only it knows when the editable content is ready.
    if (mode !== "edit") restore();
  }, [mode, restore]);
  return { remember, restore };
}
