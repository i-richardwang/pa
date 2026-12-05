import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { archiveTermFn, createTermFn, listTermsFn, restoreTermFn, updateTermFn } from "#/functions";
import { queryKeys, type TermsListParams } from "./keys_factory";

type CreateTermInput = Parameters<typeof createTermFn>[0]["data"];
type UpdateTermInput = Parameters<typeof updateTermFn>[0]["data"];
type ArchiveTermInput = Parameters<typeof archiveTermFn>[0]["data"];
type RestoreTermInput = Parameters<typeof restoreTermFn>[0]["data"];

export function termsQueryOptions(params?: TermsListParams) {
  return queryOptions({
    queryKey: queryKeys.terms.list(params),
    queryFn: ({ signal }) => listTermsFn({ data: params, signal }),
  });
}

export function useCreateTermMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateTermInput) => createTermFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
      void queryClient.invalidateQueries({ queryKey: queryKeys.feedback.all });
    },
  });
}

export function useUpdateTermMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateTermInput) => updateTermFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    },
  });
}

export function useArchiveTermMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ArchiveTermInput) => archiveTermFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    },
  });
}

export function useRestoreTermMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RestoreTermInput) => restoreTermFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.catalog });
    },
  });
}
