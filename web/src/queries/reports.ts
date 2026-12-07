import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  archiveReportFn,
  createReportFn,
  getReportFn,
  listReportsFn,
  listReportVersionsFn,
  restoreReportFn,
  restoreReportVersionFn,
  runReportFn,
  updateReportFn,
} from "#/functions";
import { type AssetListParams, queryKeys } from "./keys_factory";

type CreateReportInput = Parameters<typeof createReportFn>[0]["data"];
type UpdateReportInput = Parameters<typeof updateReportFn>[0]["data"];
type ArchiveReportInput = Parameters<typeof archiveReportFn>[0]["data"];
type RestoreReportInput = Parameters<typeof restoreReportFn>[0]["data"];
type RestoreReportVersionInput = Parameters<typeof restoreReportVersionFn>[0]["data"];
type RunReportInput = Parameters<typeof runReportFn>[0]["data"];

export function reportsQueryOptions(params?: AssetListParams) {
  return queryOptions({
    queryKey: queryKeys.reports.list(params),
    queryFn: ({ signal }) => listReportsFn({ data: params, signal }),
  });
}

export function reportQueryOptions(id: string) {
  return queryOptions({
    queryKey: queryKeys.reports.detail(id),
    queryFn: ({ signal }) => getReportFn({ data: { id }, signal }),
  });
}

export function reportVersionsQueryOptions(id: string) {
  return queryOptions({
    queryKey: queryKeys.reports.versions(id),
    queryFn: ({ signal }) => listReportVersionsFn({ data: { id }, signal }),
  });
}

export function useCreateReportMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateReportInput) => createReportFn({ data: input }),
    onSuccess: (created) => {
      queryClient.setQueryData(queryKeys.reports.detail(created.id), created);
      void queryClient.invalidateQueries({ queryKey: queryKeys.reports.all });
    },
  });
}

export function useUpdateReportMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateReportInput) => updateReportFn({ data: input }),
    onSuccess: (updated) => {
      queryClient.setQueryData(queryKeys.reports.detail(updated.id), updated);
      void queryClient.invalidateQueries({ queryKey: queryKeys.reports.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reports.versions(updated.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useArchiveReportMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ArchiveReportInput) => archiveReportFn({ data: input }),
    onSuccess: (archived) => {
      queryClient.setQueryData(queryKeys.reports.detail(archived.id), archived);
      void queryClient.invalidateQueries({ queryKey: queryKeys.reports.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useRestoreReportMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RestoreReportInput) => restoreReportFn({ data: input }),
    onSuccess: (restored) => {
      queryClient.setQueryData(queryKeys.reports.detail(restored.id), restored);
      void queryClient.invalidateQueries({ queryKey: queryKeys.reports.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useRestoreReportVersionMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RestoreReportVersionInput) => restoreReportVersionFn({ data: input }),
    onSuccess: (restored) => {
      queryClient.setQueryData(queryKeys.reports.detail(restored.id), restored);
      void queryClient.invalidateQueries({ queryKey: queryKeys.reports.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.reports.versions(restored.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.boards.all });
    },
  });
}

export function useRunReportMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ signal, ...data }: RunReportInput & { signal?: AbortSignal }) =>
      runReportFn({ data, signal }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.queryRuns.all });
    },
  });
}
