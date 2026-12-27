import { useEffect, useRef } from "react";
import { observeElementSize } from "../theme/element_size.ts";

/** Overlay scrollbars disappear on phones, even when a whole number of columns fits exactly. */
export function ColumnPosition() {
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const track = marker.current;
    const thumb = track?.firstElementChild;
    const pane = track?.parentElement;
    const content = track?.previousElementSibling;
    if (!track || !(thumb instanceof HTMLElement) || !pane || !content) return;
    let scale = 1;
    const place = () => {
      pane.toggleAttribute("data-columns-before", pane.scrollLeft > 1);
      pane.toggleAttribute(
        "data-columns-after",
        pane.scrollLeft + pane.clientWidth < pane.scrollWidth - 1,
      );
      thumb.style.transform = `translateX(${pane.scrollLeft * scale}px)`;
    };
    const measure = () => {
      scale = pane.clientWidth / (pane.scrollWidth || 1);
      if (scale < 1 || pane.scrollHeight > pane.clientHeight) pane.tabIndex = 0;
      else pane.removeAttribute("tabindex");
      track.hidden = scale >= 1 || pane.clientWidth === 0 || pane.offsetHeight > pane.clientHeight;
      thumb.style.width = `${scale * 100}%`;
      place();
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
    pane.addEventListener("scroll", place);
    return () => {
      stopFirst?.();
      stopHead?.();
      stopFoot?.();
      pane.style.scrollPadding = "";
      pane.removeAttribute("data-columns-before");
      pane.removeAttribute("data-columns-after");
      stopPane();
      stopContent();
      pane.removeEventListener("scroll", place);
    };
  }, []);
  return (
    <div
      ref={marker}
      hidden
      aria-hidden="true"
      className="pointer-events-none sticky bottom-0 left-0 z-30 -mt-0.5 h-0.5 overflow-hidden rounded-full bg-trans-5"
      data-slot="column-position"
    >
      <div className="h-full rounded-full bg-primary/35" />
    </div>
  );
}
