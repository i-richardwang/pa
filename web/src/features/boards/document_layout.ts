import type { BoardSummary, TileLayout } from "@pa/server/console-protocol";

/** Each figure supplies half of its gutter, even when several of them share a row. */
const documentGrid = [
  "grid grid-cols-6 items-start gap-x-4 [&>*]:min-w-0",
  "[&>.document-figure]:my-3",
  "[&>.document-figure+:not(.document-figure)]:mt-3",
  "[&>:not(.document-figure):has(+.document-figure)]:mb-3",
].join(" ");

/** The reader wraps each source passage separately. Continue the same rhythm across that seam. */
export const DOCUMENT_GRID = [
  documentGrid,
  "[&>[data-content-kind=markdown]+[data-content-kind=markdown]]:mt-2",
  "[&>[data-content-kind=markdown]+[data-content-kind=markdown]:has(>div>:is(h3,h4,h5,h6):first-child)]:mt-5",
].join(" ");

export const DOCUMENT_EDITOR_GRID = `${documentGrid} [&>:not(.document-figure)]:col-span-full`;

export function documentSpan(span?: TileLayout["span"], miniature = false): string {
  switch (span) {
    case "wide":
      return miniature ? "col-span-full" : "document-figure col-span-full @4xl/page:-mx-16";
    case "half":
      return miniature ? "col-span-3" : "document-figure col-span-full @xl/board:col-span-3";
    case "third":
      return miniature ? "col-span-2" : "document-figure col-span-full @3xl/board:col-span-2";
    default:
      return miniature ? "col-span-full" : "document-figure col-span-full";
  }
}

/** Adjacent prose can have different authors but forms one passage on the cover. */
export function documentCover(tiles: NonNullable<BoardSummary["composition"]>) {
  return tiles.filter((tile, i) => tile.kind !== "markdown" || tiles[i - 1]?.kind !== "markdown");
}
