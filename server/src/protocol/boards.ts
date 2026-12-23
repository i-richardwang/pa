import type { CrystalBoxPayload, DiffSummary, QueryComparison } from "@pa/kernel/protocol";
import type { ArtifactDrift, ArtifactView, ResolvedPins } from "./artifacts.ts";

export type BoardPreset = "dashboard" | "report";
export type BoardVisibility = "private" | "shared";

export interface TileLayout {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const GRID_COLUMNS = 12;
/** The three tile heights, in grid rows. */
export const TILE_ROWS = { compact: 4, standard: 8, spacious: 12 } as const;

/** A card of figures alone, which a compact tile holds. */
const isScalarCard = ({ rows, columns }: Pick<CrystalBoxPayload, "rows" | "columns">) =>
  rows.length === 1 && columns.every((c) => c.role === "measure");

/** The tile a card needs: figures alone take little room, wide tables a full row. */
export function suggestTileSize(
  payload: Pick<CrystalBoxPayload, "rows" | "columns">,
): Pick<TileLayout, "w" | "h"> {
  if (isScalarCard(payload)) return { w: 4, h: TILE_ROWS.compact };
  const { columns } = payload;
  const dimensions = columns.filter((c) => c.role === "dimension").length;
  const measures = columns.filter((c) => c.role === "measure").length;
  const wide = dimensions >= 2 || measures >= 4 || columns.length >= 6;
  return { w: wide ? GRID_COLUMNS : 6, h: TILE_ROWS.standard };
}

/**
 * Where a new tile lands: beside the last tile of the bottom-most row when it fits there, else at
 * the left edge. Either way it rests on what its columns already hold, so no other tile moves.
 */
export function nextTileLayout(
  tiles: readonly { layout: TileLayout }[],
  size: Pick<TileLayout, "w" | "h">,
): TileLayout {
  const floor = (x: number) =>
    Math.max(
      0,
      ...tiles.flatMap(({ layout: t }) => (t.x < x + size.w && x < t.x + t.w ? [t.y + t.h] : [])),
    );
  const lastRow = Math.max(0, ...tiles.map((t) => t.layout.y));
  const right = Math.max(
    0,
    ...tiles.flatMap(({ layout: t }) => (t.y === lastRow ? [t.x + t.w] : [])),
  );
  const x = right + size.w <= GRID_COLUMNS && floor(right) <= lastRow ? right : 0;
  return { x, y: floor(x), ...size };
}

export interface BoardSummary {
  revision: number;
  id: string;
  title: string;
  description?: string;
  preset: BoardPreset;
  visibility: BoardVisibility;
  owner: "self" | "shared";
  archived: boolean;
  tile_count: number;
  composition?: { id: string; kind: "markdown" | "artifact"; layout: TileLayout }[];
  /** Some artifact tile's logic, closure or vintage pin lags its upstream. */
  has_drift: boolean;
  created_at: string;
  updated_at: string;
}

export interface MarkdownTile {
  markdown_text: string;
  /** The publication the text was written against; absent once a person has written or edited it. */
  authored_publication_version?: string;
}

type TileBase = { id: string; layout: TileLayout; position: number };
export type BoardTileView =
  | (TileBase & { kind: "markdown" } & MarkdownTile)
  | (TileBase & {
      kind: "artifact";
      available: true;
      artifact_id: string;
      artifact: ArtifactView;
      has_drift: boolean;
    })
  /** The caller cannot read the artifact; nothing about it is disclosed. */
  | (TileBase & { kind: "artifact"; available: false; message: string });

export interface BoardView extends BoardSummary {
  tiles: BoardTileView[];
}

export interface TileRun {
  tile_id: string;
  artifact_id: string;
  payload: CrystalBoxPayload;
  drift: ArtifactDrift;
  resolved_pins: ResolvedPins;
}

/** Pinned and latest runs side by side; deltas read latest minus pinned. */
export interface TileDriftComparison {
  tile_id: string;
  artifact_id: string;
  drift: ArtifactDrift;
  /** Structural diff when the pinned and latest runs executed different logic versions. */
  diff?: DiffSummary;
  pinned: CrystalBoxPayload;
  latest: CrystalBoxPayload;
  comparison: QueryComparison;
}

export interface TileUpgrade {
  tile_id: string;
  artifact: ArtifactView;
  /** The tile moved to an independent copy because its view belongs to someone else or is shown by another tile. */
  copied: boolean;
  payload: CrystalBoxPayload;
  resolved_pins: ResolvedPins;
}

/** Upgrading every drifted tile of a board; `skipped` counts drifted tiles left on their pins. */
export interface BoardBatchUpgrade {
  tiles: TileUpgrade[];
  failures: { tile_id: string; title: string; message: string }[];
  summary: { drifted: number; upgraded: number; copied: number; skipped: number };
}
