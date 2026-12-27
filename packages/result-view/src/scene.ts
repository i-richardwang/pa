/** A summary is earned by a scalar KPI. It cannot be forced over a saved chart or table. */
export type ResultFrame = "compact" | "standard" | "analysis";
export type CardScene =
  | { kind: "reading"; fullscreen: boolean; frame: "compact" | "standard" }
  | { kind: "analysis"; fullscreen: boolean };
export type ResultSurface = ResultFrame | "summary";

/** Height of a chart whose container sets none; a container with a height is filled instead. */
export const FLOW_CHART_HEIGHT = 320;
/** Height a chart in a tile asks for: what it takes in a frame that only sets a limit. */
export const TILE_CHART_HEIGHT = 256;

/**
 * A scrolling pane of a stage: it takes the room its container leaves, or, where the container
 * sets no height, stops growing at the limit its surface sets in `--pa-pane-limit`.
 */
export function scrollPane(fill: boolean): string {
  return fill ? "min-h-0 flex-1 overflow-auto" : "max-h-(--pa-pane-limit) overflow-auto";
}
