import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  cloneFreezeBoardFn,
  batchUpgradeBoardFn,
  archiveBoardFn,
  type BoardCreateInput,
  compareTileDriftFn,
  type BoardListInput,
  type BoardUpdateInput,
  createBoardFn,
  freezeBoardFn,
  getBoardFn,
  listBoardsFn,
  runTileFn,
  upgradeTilePinFn,
  updateBoardFn,
} from "#/functions";
import { queryKeys } from "./keys_factory";

export type TileUpgradeInput = Parameters<typeof upgradeTilePinFn>[0]["data"];
export type TileRunInput = Parameters<typeof runTileFn>[0]["data"];

export function boardsQueryOptions(params: BoardListInput = {}) {
  return queryOptions({
    queryKey: queryKeys.boards.list(params),
    queryFn: ({ signal }) => listBoardsFn({ data: params, signal }),
  });
}

export function boardQueryOptions(id: string) {
  return queryOptions({
    queryKey: queryKeys.boards.detail(id),
    queryFn: ({ signal }) => getBoardFn({ data: { id }, signal }),
  });
}

export function useCreateBoardMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: BoardCreateInput) => createBoardFn({ data: input }),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.boards.lists, refetchType: "all" }),
  });
}

// Upgrading closes the comparison sheet. Only rerun the visible cards, not both sides of the closing comparison.
const tileRuns = (id: string) => [...queryKeys.boards.tiles(id), "run"] as const;

/**
 * Settles only once every board list and this board are fresh, so callers that navigate on
 * success land on current data. Tile results re-run only when the mutation changed their pins.
 */
function useBoardMutation<T, R extends { id: string }>(
  run: (input: T) => Promise<R>,
  {
    repinsTiles,
    invalidatesArtifacts = false,
  }: { repinsTiles: boolean; invalidatesArtifacts?: boolean },
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async (board) => {
      if (repinsTiles) void queryClient.invalidateQueries({ queryKey: tileRuns(board.id) });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.boards.lists, refetchType: "all" }),
        queryClient.invalidateQueries({ queryKey: queryKeys.boards.detail(board.id) }),
        ...(invalidatesArtifacts
          ? [queryClient.invalidateQueries({ queryKey: queryKeys.artifacts.all })]
          : []),
      ]);
    },
  });
}

export function useUpdateBoardMutation() {
  return useBoardMutation(
    (input: { id: string; patch: BoardUpdateInput }) => updateBoardFn({ data: input }),
    { repinsTiles: false },
  );
}

export function useArchiveBoardMutation() {
  return useBoardMutation((id: string) => archiveBoardFn({ data: { id } }), {
    repinsTiles: false,
  });
}

export function useFreezeBoardMutation() {
  return useBoardMutation((id: string) => freezeBoardFn({ data: { id } }), {
    repinsTiles: true,
    invalidatesArtifacts: true,
  });
}

export function useUpgradeTileMutation() {
  return useBoardMutation(
    async (input: TileUpgradeInput) => {
      await upgradeTilePinFn({ data: input });
      return { id: input.board_id };
    },
    { repinsTiles: true, invalidatesArtifacts: true },
  );
}

/** One tile under the board's viewport; keyed by every viewport field so filters refetch. */
export function tileRunQueryOptions(input: TileRunInput) {
  return queryOptions({
    queryKey: [...tileRuns(input.board_id), input] as const,
    queryFn: ({ signal }) => runTileFn({ data: input, signal }),
    staleTime: 5 * 60_000,
  });
}

export function tileDriftQueryOptions(boardId: string, tileId: string) {
  return queryOptions({
    queryKey: [...queryKeys.boards.tiles(boardId), "drift", tileId] as const,
    gcTime: 0,
    queryFn: ({ signal }) =>
      compareTileDriftFn({ data: { board_id: boardId, tile_id: tileId }, signal }),
  });
}

export function useCloneFreezeBoardMutation() {
  return useBoardMutation(
    (data: Parameters<typeof cloneFreezeBoardFn>[0]["data"]) => cloneFreezeBoardFn({ data }),
    { repinsTiles: false, invalidatesArtifacts: true },
  );
}
export function useBatchUpgradeBoardMutation() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => batchUpgradeBoardFn({ data: { id } }),
    onSuccess: (_, id) =>
      Promise.all(
        [
          queryKeys.boards.lists,
          queryKeys.boards.detail(id),
          tileRuns(id),
          queryKeys.artifacts.all,
        ].map((queryKey) => client.invalidateQueries({ queryKey })),
      ),
  });
}
