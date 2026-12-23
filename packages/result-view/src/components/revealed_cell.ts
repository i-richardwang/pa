import { type RefObject, useEffect, useRef } from "react";
import type { CardHighlightCell } from "../card_host.ts";

/** Keeps a revealed cell clear of the headers, footers and first columns that stick to its pane. */
export const REVEALED = "scroll-my-10 scroll-ml-40";

const SCROLLABLE = /auto|scroll/;

/** The nearest scrolling box inside the card that owns `element`; never the page or thread. */
function cardScrollPane(element: HTMLElement): HTMLElement | null {
  const card = element.closest("article");
  for (
    let parent = element.parentElement;
    parent && parent !== card;
    parent = parent.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(parent);
    if (
      SCROLLABLE.test(overflowX) ||
      SCROLLABLE.test(overflowY) ||
      parent.classList.contains("overflow-auto")
    )
      return parent;
  }
  return null;
}

/** Scrolls only the card's own pane, keeping the page and conversation still on every browser. */
export function scrollCellIntoPane(element: HTMLElement, behavior: ScrollBehavior): void {
  const pane = cardScrollPane(element);
  if (!pane) return;
  const cell = element.getBoundingClientRect();
  const box = pane.getBoundingClientRect();
  const style = getComputedStyle(element);
  const topGap = Number.parseFloat(style.scrollMarginTop) || 0;
  const bottomGap = Number.parseFloat(style.scrollMarginBottom) || 0;
  const leftGap = Number.parseFloat(style.scrollMarginLeft) || 0;
  const rightGap = Number.parseFloat(style.scrollMarginRight) || 0;
  let top = pane.scrollTop;
  if (cell.top - topGap < box.top) top = Math.max(0, top + cell.top - topGap - box.top);
  else if (cell.bottom + bottomGap > box.bottom) top += cell.bottom + bottomGap - box.bottom;
  let left = pane.scrollLeft;
  if (cell.left - leftGap < box.left) left = Math.max(0, left + cell.left - leftGap - box.left);
  else if (cell.right + rightGap > box.right) left += cell.right + rightGap - box.right;
  if (top === pane.scrollTop && left === pane.scrollLeft) return;
  if (typeof pane.scrollTo === "function") pane.scrollTo({ top, left, behavior });
  else {
    pane.scrollTop = top;
    pane.scrollLeft = left;
  }
}

/** For the element showing `cell`: scrolls it into its pane whenever another cell is singled out. */
export function useRevealedCell<T extends HTMLElement>(
  cell: CardHighlightCell | undefined,
): RefObject<T | null> {
  const ref = useRef<T>(null);
  const { row_index, col_key } = cell ?? {};
  // biome-ignore lint/correctness/useExhaustiveDependencies: 换了一个单元格才是滚动的时机，读者自己的滚动不被拉回
  useEffect(() => {
    const element = ref.current;
    if (!element || col_key === undefined) return;
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    scrollCellIntoPane(element, still ? "auto" : "smooth");
  }, [row_index, col_key]);
  return ref;
}
