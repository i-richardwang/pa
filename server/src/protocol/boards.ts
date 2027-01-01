import { z } from "zod";
import type { CrystalBoxPayload, OrgScopeSource, QueryComparison } from "@pa/kernel/protocol";
import type { ArtifactDrift, ArtifactView, ResolvedPins } from "./artifacts.ts";

/** Pin policy. Only report requires every view to be fully locked. */
export type BoardPreset = "dashboard" | "report";
export type BoardVisibility = "private" | "shared";

export const BoardLayoutSchema = z.enum(["grid", "document"]);
export type BoardLayout = z.infer<typeof BoardLayoutSchema>;

/** Clients that omit the layout get the conventional layout for the requested pin policy. */
export function boardLayout(board: Pick<BoardSummary, "layout_mode" | "preset">): BoardLayout {
  return board.layout_mode ?? (board.preset === "report" ? "document" : "grid");
}

export const DocumentSpanSchema = z.enum(["wide", "half", "third"]);

export interface TileLayout {
  span?: z.infer<typeof DocumentSpanSchema>;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const GRID_COLUMNS = 12;
export const MAX_BOARD_TEXT = 30_000;
export const MAX_BOARD_TILES = 100;
export const TileSizeSchema = z.strictObject({
  w: z.int().min(1).max(GRID_COLUMNS),
  h: z.int().min(1).max(48),
});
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
  layout_mode?: BoardLayout;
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
  model_authored?: true;
  /** Rewording never advances the data behind a statement. */
  authored_publication_version?: string;
}

export function isModelText(tile: MarkdownTile): boolean {
  return tile.model_authored === true || tile.authored_publication_version !== undefined;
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

// Authors choose on light paper. Night colours are derived, never sent by clients.
function legibleStroke(hex: string) {
  const linear = (start: number) => {
    const c = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5) <= 0.28;
}

export const CustomPaletteSchema = z
  .array(
    z
      .string()
      .toLowerCase()
      .regex(/^#[0-9a-f]{6}$/, "请输入六位十六进制色值")
      .refine(legibleStroke, "颜色过浅，请选择更深的颜色"),
  )
  .length(8)
  .refine((colors) => new Set(colors).size === colors.length, "与其他系列颜色重复");

export const BoardChartStyleSchema = z.strictObject({
  palette: z.union([z.enum(["classic", "mineral"]), CustomPaletteSchema]),
  design: z.enum(["standard", "briefing", "editorial"]),
});
export type BoardChartStyle = z.infer<typeof BoardChartStyleSchema>;

export interface BoardView extends BoardSummary {
  chart_style?: BoardChartStyle;
  tiles: BoardTileView[];
  /** Every governed source the viewport must narrow. Null if a readable view cannot resolve. */
  org_sources: OrgScopeSource[] | null;
  /** Preview changes only the data vintage, retaining each view's logic policy. */
  latest_org_sources: OrgScopeSource[] | null;
}

export interface TileRun {
  tile_id: string;
  artifact_id: string;
  payload: CrystalBoxPayload;
  drift: ArtifactDrift;
  resolved_pins: ResolvedPins;
}

/**
 * Pinned and latest runs side by side; deltas read latest minus pinned. `comparison.diffs` holds
 * each metric that ran on different logic versions.
 */
export interface TileDriftComparison {
  tile_id: string;
  artifact_id: string;
  drift: ArtifactDrift;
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

type Placed = { layout: TileLayout };

/** Position, not geometry, orders a document. New blocks never displace saved coordinates. */
export function nextDocumentLayout(
  tiles: readonly Placed[],
  h: number = TILE_ROWS.compact,
): TileLayout {
  return {
    x: 0,
    y: Math.max(0, ...tiles.map(({ layout }) => layout.y + layout.h)),
    w: GRID_COLUMNS,
    h,
  };
}

export function readingOrder<T extends Placed>(tiles: readonly T[]): T[] {
  return [...tiles].sort((a, b) => a.layout.y - b.layout.y || a.layout.x - b.layout.x);
}

export function boardReadingOrder(board: BoardView): BoardTileView[] {
  return boardLayout(board) === "document" ? board.tiles : readingOrder(board.tiles);
}

/** A full-width insertion splits the grid between rows, keeping neighbours on either side together. */
export function insertRow<T extends Placed & { id?: string }>(
  tiles: readonly T[],
  addition: T,
  after?: string,
): T[] {
  const ordered = readingOrder(tiles);
  const anchor = after === undefined ? undefined : ordered.find((t) => t.id === after);
  const cut = anchor ? ordered.findIndex((t) => t.layout.y > anchor.layout.y) : -1;
  const before = cut < 0 ? ordered : ordered.slice(0, cut);
  const rest = cut < 0 ? [] : ordered.slice(cut);
  const y = Math.max(0, ...before.map((t) => t.layout.y + t.layout.h));
  const offset = y + addition.layout.h - (rest[0]?.layout.y ?? 0);
  return [
    ...before,
    { ...addition, layout: { ...addition.layout, x: 0, y, w: GRID_COLUMNS } },
    ...rest.map((t) => ({ ...t, layout: { ...t.layout, y: t.layout.y + offset } })),
  ];
}
