import { observeElementSize } from "../theme/element_size.ts";

export function columnPosition(pane: HTMLElement | null) {
  const content = pane?.firstElementChild;
  if (!pane || !content) return;
  let overflow = 0;
  const edges = () => {
    pane.toggleAttribute("data-more-left", pane.scrollLeft > 1);
    pane.toggleAttribute("data-more-right", overflow - pane.scrollLeft > 1);
  };
  const measure = () => {
    overflow = pane.scrollWidth - pane.clientWidth;
    edges();
    if (overflow > 0 || pane.scrollHeight > pane.clientHeight) pane.tabIndex = 0;
    else if (pane.matches(":focus")) pane.tabIndex = -1;
    else pane.removeAttribute("tabindex");
  };
  // Browser focus navigation and scrollIntoView must clear the frozen cells.
  const table = pane.querySelector("table");
  const head = table?.tHead;
  const foot = table?.tFoot;
  const first = head?.querySelector("tr:last-child > th:first-child");
  const stopFirst =
    first &&
    observeElementSize(first, ({ width }) => {
      pane.style.scrollPaddingLeft = `${width}px`;
    });
  const stopHead =
    head &&
    observeElementSize(head, ({ height }) => {
      pane.style.scrollPaddingTop = `${height}px`;
    });
  const stopFoot =
    foot &&
    observeElementSize(foot, ({ height }) => {
      pane.style.scrollPaddingBottom = `${height}px`;
    });
  pane.addEventListener("scroll", edges, { passive: true });
  const stopPane = observeElementSize(pane, measure);
  const stopContent = observeElementSize(content, measure);

  return () => {
    pane.removeEventListener("scroll", edges);
    pane.removeAttribute("data-more-left");
    pane.removeAttribute("data-more-right");
    stopFirst?.();
    stopHead?.();
    stopFoot?.();
    pane.style.scrollPadding = "";
    if (!pane.matches(":focus")) pane.removeAttribute("tabindex");
    stopPane();
    stopContent();
  };
}
