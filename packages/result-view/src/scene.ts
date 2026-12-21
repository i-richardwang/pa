export type ViewScene = "card" | "tile";

/** Height of a chart whose container sets none; a container with a height is filled instead. */
export const FLOW_CHART_HEIGHT = 320;

/**
 * A scrolling pane of a stage: it takes the room its container leaves, or, where the container
 * sets no height, stops growing at a share of the viewport.
 */
export function scrollPane(fill: boolean): string {
  return fill ? "min-h-0 flex-1 overflow-auto" : "max-h-[min(70dvh,40rem)] overflow-auto";
}
