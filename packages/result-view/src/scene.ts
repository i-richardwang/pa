/** A summary is earned by a scalar KPI. It cannot be forced over a saved chart or table. */
export type ResultFrame = "compact" | "standard" | "analysis";
export type CardScene =
  | { kind: "reading"; fullscreen: boolean; frame: "compact" | "standard" }
  | { kind: "analysis"; fullscreen: boolean; bounded?: boolean };
export type ResultSurface = ResultFrame | "summary";

/** Tiles and fullscreen views fill their frame. An inline result may only have an upper bound. */
export type StageHeight = "fill" | "bounded" | undefined;

/** A bounded chart keeps its minimum canvas and legend together, even in a short frame. */
export function chartColumn(height: StageHeight) {
  if (!height) return "";
  return height === "bounded" ? "flex flex-1 flex-col" : "flex min-h-0 flex-1 flex-col";
}

/** Under a maximum height, lists keep their natural rows and the card owns scrolling. */
export function listPane(height: StageHeight): string {
  return height === "bounded" ? "shrink-0" : scrollPane(height === "fill");
}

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
