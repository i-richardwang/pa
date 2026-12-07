import type { QueryHistoryListQuery } from "@pa/semantic";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  createExportTicketFn,
  getQueryRunFn,
  inspectRecordsFn,
  listQueryRunsFn,
  runQueryFn,
} from "#/functions";
import { queryKeys } from "./keys_factory";

type RunQueryInput = Parameters<typeof runQueryFn>[0]["data"];
type InspectRecordsInput = Parameters<typeof inspectRecordsFn>[0]["data"];
type CreateExportTicketInput = Parameters<typeof createExportTicketFn>[0]["data"];

export function queryRunsQueryOptions(filter?: QueryHistoryListQuery) {
  return queryOptions({
    queryKey: queryKeys.queryRuns.list(filter),
    queryFn: ({ signal }) => listQueryRunsFn({ data: filter, signal }),
  });
}

export function queryRunQueryOptions(runId: string) {
  return queryOptions({
    queryKey: queryKeys.queryRuns.detail(runId),
    queryFn: ({ signal }) => getQueryRunFn({ data: { runId }, signal }),
  });
}

export function useRunQueryMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ signal, ...data }: RunQueryInput & { signal?: AbortSignal }) =>
      runQueryFn({ data, signal }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.queryRuns.all });
    },
  });
}

export function inspectRecordsQueryOptions(input: InspectRecordsInput | null) {
  return queryOptions({
    queryKey: [
      "board-records",
      input?.run_id ?? "",
      input?.column ?? "",
      input?.metric ?? "",
      input?.bucket_idx ?? 0,
      input?.cell_coordinates ?? {},
      input?.summary ?? false,
      input?.expected_as_of ?? "",
      input?.search ?? "",
      input?.sort ?? null,
      input?.offset ?? 0,
      input?.limit ?? 0,
    ] as const,
    queryFn: ({ signal }) => {
      if (!input) {
        throw new Error("缺少下钻上下文");
      }
      return inspectRecordsFn({ data: input, signal });
    },
    enabled: input !== null,
  });
}

export function useInspectRecordsMutation() {
  return useMutation({
    mutationFn: (input: InspectRecordsInput) => inspectRecordsFn({ data: input }),
  });
}

export function useCreateExportTicketMutation() {
  return useMutation({
    mutationFn: (input: CreateExportTicketInput) => createExportTicketFn({ data: input }),
  });
}
