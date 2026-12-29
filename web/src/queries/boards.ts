import { type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  cloneFreezeBoardFn,
  batchUpgradeBoardFn,
  archiveBoardFn,
  type BoardCreateInput,
  compareTileDriftFn,
  type BoardListInput,
  type BoardUpdateInput,
  createBoardFn,
  crystallizeBriefFn,
  freezeBoardFn,
  getBoardFn,
  listBoardsFn,
  pinRunFn,
  runTileFn,
  upgradeTilePinFn,
  updateBoardFn,
} from "#/functions";
import { queryKeys } from "./keys_factory";

type PinRunInput = Parameters<typeof pinRunFn>[0]["data"];
type CrystallizeBriefInput = Parameters<typeof crystallizeBriefFn>[0]["data"];
type TileUpgradeInput = Parameters<typeof upgradeTilePinFn>[0]["data"];
type TileRunInput = Parameters<typeof runTileFn>[0]["data"];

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

export const refreshBoard = (queryClient: QueryClient, id: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.boards.lists, refetchType: "all" }),
    queryClient.invalidateQueries({ queryKey: queryKeys.boards.detail(id) }),
  ]);

/**
 * Settles only once every board list and this board are fresh, so callers that navigate on
 * success land on current data. Tile results re-run only when the mutation changed their pins.
 */
function useBoardMutation<T, R extends { id: string }>(
  run: (input: T) => Promise<R>,
  {
    edits,
    repinsTiles = false,
    invalidatesArtifacts = false,
  }: {
    /** The existing board the write starts from; a refused write re-reads it for the next attempt. */
    edits: (input: T) => string | undefined;
    repinsTiles?: boolean;
    invalidatesArtifacts?: boolean;
  },
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async (board) => {
      // Upgrading closes the comparison sheet: only the visible cards re-run, not both of its sides.
      if (repinsTiles)
        void queryClient.invalidateQueries({ queryKey: queryKeys.boards.tileRuns(board.id) });
      await Promise.all([
        refreshBoard(queryClient, board.id),
        // A board write can save a shared view and copy its owner's private dependencies.
        ...(invalidatesArtifacts
          ? [queryKeys.artifacts.all, queryKeys.personalMetrics].map((queryKey) =>
              queryClient.invalidateQueries({ queryKey }),
            )
          : []),
      ]);
    },
    onError: (_, input) => {
      const id = edits(input);
      if (id) void refreshBoard(queryClient, id);
    },
  });
}

export function useUpdateBoardMutation() {
  return useBoardMutation(
    (input: { id: string; patch: BoardUpdateInput }) => updateBoardFn({ data: input }),
    { edits: ({ id }) => id },
  );
}

export function usePinRunMutation() {
  return useBoardMutation((input: PinRunInput) => pinRunFn({ data: input }), {
    edits: ({ board }) => (board.kind === "existing" ? board.id : undefined),
    invalidatesArtifacts: true,
  });
}

export function useCrystallizeBriefMutation() {
  return useBoardMutation((data: CrystallizeBriefInput) => crystallizeBriefFn({ data }), {
    edits: () => undefined,
    invalidatesArtifacts: true,
  });
}

export function useArchiveBoardMutation() {
  return useBoardMutation((id: string) => archiveBoardFn({ data: { id } }), { edits: (id) => id });
}

export function useFreezeBoardMutation() {
  return useBoardMutation((id: string) => freezeBoardFn({ data: { id } }), {
    edits: (id) => id,
    repinsTiles: true,
    invalidatesArtifacts: true,
  });
}

export function useCloneFreezeBoardMutation() {
  return useBoardMutation(
    (data: Parameters<typeof cloneFreezeBoardFn>[0]["data"]) => cloneFreezeBoardFn({ data }),
    { edits: ({ id }) => id, invalidatesArtifacts: true },
  );
}

export function useUpgradeTileMutation() {
  return useBoardMutation(
    async (input: TileUpgradeInput) => {
      const { copied } = await upgradeTilePinFn({ data: input });
      return { id: input.board_id, copied };
    },
    { edits: (input) => input.board_id, repinsTiles: true, invalidatesArtifacts: true },
  );
}

export function useBatchUpgradeBoardMutation() {
  return useBoardMutation(
    async (id: string) => ({ ...(await batchUpgradeBoardFn({ data: { id } })), id }),
    { edits: (id) => id, repinsTiles: true, invalidatesArtifacts: true },
  );
}

/** A tile can change its view without changing its ID. The server resolves the view at run time. */
export function tileRunQueryOptions(input: TileRunInput, artifactId: string) {
  const identity = { ...input, artifact_id: artifactId };
  return queryOptions({
    queryKey: queryKeys.boards.tileRun(identity),
    queryFn: async ({ signal }) => {
      const result = await runTileFn({ data: input, signal });
      if (result.artifact_id !== artifactId) throw new Error("视图已更换，请刷新页面");
      return result;
    },
    staleTime: 5 * 60_000,
  });
}

export function tileDriftQueryOptions(boardId: string, tileId: string) {
  return queryOptions({
    queryKey: queryKeys.boards.tileDrift(boardId, tileId),
    gcTime: 0,
    queryFn: ({ signal }) =>
      compareTileDriftFn({ data: { board_id: boardId, tile_id: tileId }, signal }),
  });
}
