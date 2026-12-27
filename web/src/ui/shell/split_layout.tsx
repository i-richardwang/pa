import { type ReactNode, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { ListPageBody, useSetSplitPage } from "./layout_chrome";

const SPLIT = {
  threshold: 800,
  gap: 6,
  readerMin: 456,
  readerMax: 880,
  directory: { min: 288, initial: 320, max: 440 },
} as const;

export function directoryBounds(width: number) {
  const { directory, threshold, gap, readerMin } = SPLIT;
  if (width < threshold) return null;
  return { ...directory, max: Math.min(directory.max, Math.floor(width) - gap - readerMin) };
}

// Measure outside the page cap and gutters: entering split mode must not change the observed width.
export function useSplitLayout() {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const panel = host.current!;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    setWidth(panel.clientWidth);
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);
  const bounds = directoryBounds(width);
  useSetSplitPage(!!bounds);
  return { host, bounds };
}

// Both panes stay mounted as the workspace narrows, preserving the query and scroll position.
export function SplitLayout({
  layout: { host, bounds },
  directory,
  reader,
  floating,
  panelProps,
  pending,
}: {
  layout: ReturnType<typeof useSplitLayout>;
  directory: ReactNode;
  reader: ReactNode;
  floating?: ReactNode;
  panelProps: React.HTMLAttributes<HTMLDivElement>;
  pending: boolean;
}) {
  const id = useId();
  const made = Magpie.useSidePanelWidth();
  return (
    <div ref={host} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ListPageBody
        className={
          bounds ? "relative max-w-none px-0 @2xl/page:px-0" : "@container/catalog relative"
        }
      >
        <div
          {...panelProps}
          aria-busy={pending}
          className="flex min-h-0 flex-1 gap-(--split-gap) outline-none"
          style={{ "--split-gap": `${SPLIT.gap}px` } as React.CSSProperties}
        >
          <div
            data-slot="list-pane"
            id={id}
            className={cn(
              "relative min-h-0 min-w-0 flex-col",
              !bounds && reader ? "hidden" : "flex",
              bounds ? "flex-none rounded-3xl bg-page px-2 pt-titlebar" : "flex-1",
            )}
            style={bounds ? { width: Magpie.widthWithin(bounds, made) } : undefined}
          >
            {directory}
            {bounds && (
              <Magpie.ResizeEdge
                className="-right-(--split-gap) w-(--split-gap)"
                bounds={bounds}
                controls={id}
                label="调整列表宽度"
                made={made}
                grows="end"
                onResize={Magpie.setSidePanelWidth}
              />
            )}
          </div>
          <div
            data-slot="reader-pane"
            className={
              bounds
                ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-3xl bg-page"
                : "contents"
            }
          >
            <div
              className={bounds ? "mx-auto flex min-h-0 w-full flex-1 flex-col" : "contents"}
              style={bounds ? { maxWidth: SPLIT.readerMax } : undefined}
            >
              {reader}
            </div>
          </div>
        </div>
        {floating && (
          <div className="pointer-events-none absolute inset-x-2 bottom-5 flex justify-center">
            {floating}
          </div>
        )}
      </ListPageBody>
    </div>
  );
}
