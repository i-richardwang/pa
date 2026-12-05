import type { OrgSelection, TimeSpec } from "@pa/semantic";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  addReportToBoardFn,
  archiveBoardFn,
  createBoardFn,
  getBoardFn,
  listBoardsFn,
  restoreBoardFn,
  runBoardTileFn,
  runReportFn,
  updateBoardFn,
} from "#/functions";
import { type AssetListParams, queryKeys } from "./keys_factory";

type CreateBoardInput = Parameters<typeof createBoardFn>[0]["data"];
type UpdateBoardInput = Parameters<typeof updateBoardFn>[0]["data"];
type AddReportToBoardInput = Parameters<typeof addReportToBoardFn>[0]["data"];
type ArchiveBoardInput = Parameters<typeof archiveBoardFn>[0]["data"];
type RestoreBoardInput = Parameters<typeof restoreBoardFn>[0]["data"];

export function boardsQueryOptions(params?: AssetListParams) {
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
    mutationFn: (input: CreateBoardInput) => createBoardFn({ data: input }),
    onSuccess: (created) => {
      queryClient.setQueryData(queryKeys.boards.detail(created.id), created);
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useUpdateBoardMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateBoardInput) => updateBoardFn({ data: input }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.boards.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useAddReportToBoardMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AddReportToBoardInput) => addReportToBoardFn({ data: input }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.boards.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useArchiveBoardMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ArchiveBoardInput) => archiveBoardFn({ data: input }),
    onSuccess: (archived) => {
      queryClient.setQueryData(queryKeys.boards.detail(archived.id), archived);
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useRestoreBoardMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RestoreBoardInput) => restoreBoardFn({ data: input }),
    onSuccess: (restored) => {
      queryClient.setQueryData(queryKeys.boards.detail(restored.id), restored);
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

type BoardTileRunQueryParams = {
  boardId: string;
  boardRevision: number;
  persisted: boolean;
  reportId: string;
  timeOverride: TimeSpec | null;
  orgFilter: OrgSelection | null;
  enabled: boolean;
};

export function boardTileRunQueryOptions({
  boardId,
  boardRevision,
  persisted,
  reportId,
  timeOverride,
  orgFilter,
  enabled,
}: BoardTileRunQueryParams) {
  return queryOptions({
    queryKey: [
      "board-tile",
      boardId,
      reportId,
      persisted ? boardRevision : "draft",
      timeOverride,
      orgFilter,
    ] as const,
    queryFn: ({ signal }) =>
      persisted
        ? runBoardTileFn({
            data: {
              board_id: boardId,
              report_id: reportId,
              time_override: timeOverride,
              org_filter: orgFilter,
            },
            signal,
          })
        : runReportFn({
            data: {
              id: reportId,
              time_override: timeOverride,
              org_filter: orgFilter,
            },
            signal,
          }),
    enabled,
    staleTime: 60_000,
  });
}
