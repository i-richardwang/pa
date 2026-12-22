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

type TileBase = { id: string; layout: TileLayout; position: number };
export type BoardTileView =
  | (TileBase & { kind: "markdown"; markdown_text: string })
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
  payload: CrystalBoxPayload;
  resolved_pins: ResolvedPins;
}

/** Upgrading every drifted tile of a board; `skipped` counts drifted tiles left on their pins. */
export interface BoardBatchUpgrade {
  tiles: TileUpgrade[];
  failures: { tile_id: string; title: string; message: string }[];
  summary: { drifted: number; upgraded: number; copied: number; skipped: number };
}
