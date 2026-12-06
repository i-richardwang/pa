import type { BoardDto, PrincipalDto } from "@pa/semantic";
import { normalizeBoardDefaults } from "./board_filters";
import { type BoardDraftTile, normalizeBoardTiles } from "./tile_sizing";

export type BoardDraftState = {
  name: string;
  visibility: BoardDto["visibility"];
  is_official: boolean;
  default_filters: BoardDto["default_filters"];
  tiles: BoardDraftTile[];
};

export function beginBoardDraft(board: BoardDto): BoardDraftState {
  return {
    name: board.name,
    visibility: board.visibility,
    is_official: board.is_official,
    default_filters: normalizeBoardDefaults(board.default_filters),
    tiles: normalizeBoardTiles(board.tiles),
  };
}

function stableFiltersSnapshot(filters: BoardDto["default_filters"]): string {
  const defaults = normalizeBoardDefaults(filters);
  defaults.organizations.sort();
  defaults.department_ids.sort();
  return JSON.stringify(defaults);
}

export function isBoardDraftDirty(draft: BoardDraftState, baseline: BoardDraftState): boolean {
  if (
    draft.name !== baseline.name ||
    draft.visibility !== baseline.visibility ||
    draft.is_official !== baseline.is_official
  ) {
    return true;
  }
  if (
    stableFiltersSnapshot(draft.default_filters) !== stableFiltersSnapshot(baseline.default_filters)
  ) {
    return true;
  }
  if (draft.tiles.length !== baseline.tiles.length) return true;
  return draft.tiles.some(
    (tile, index) => tileSnapshot(tile) !== tileSnapshot(baseline.tiles[index]),
  );
}

function tileSnapshot(tile: BoardDraftTile): string {
  const body = tile.type === "report" ? `r:${tile.report_id}` : `t:${tile.text}`;
  return `${tile.id}|${body}|${tile.x},${tile.y},${tile.w},${tile.h}`;
}

export function canEditBoard(
  board: Pick<BoardDto, "owner_id" | "visibility">,
  principal: PrincipalDto | null | undefined,
): boolean {
  if (!principal || principal.role === "viewer") return false;
  return (
    board.owner_id === principal.userId ||
    (principal.role === "admin" && board.visibility === "shared")
  );
}
