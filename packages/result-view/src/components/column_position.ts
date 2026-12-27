import { observeElementSize } from "../theme/element_size.ts";

export function columnPosition(pane: HTMLElement | null) {
  const content = pane?.firstElementChild;
  if (!pane || !content) return;
  const measure = () => {
    if (pane.scrollWidth > pane.clientWidth || pane.scrollHeight > pane.clientHeight)
      pane.tabIndex = 0;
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
  const stopPane = observeElementSize(pane, measure);
  const stopContent = observeElementSize(content, measure);

  return () => {
    stopFirst?.();
    stopHead?.();
    stopFoot?.();
    pane.style.scrollPadding = "";
    pane.removeAttribute("tabindex");
    stopPane();
    stopContent();
  };
}
