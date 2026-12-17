import type { AdminUsersListQuery, FeedbackListQuery } from "@pa/kernel/protocol";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type AuditOverviewQuery,
  createApiKeyFn,
  createTermFn,
  createUserFn,
  type GrantableSensitivity,
  getAuditOverviewFn,
  getGovernanceInfoFn,
  listApiKeysFn,
  listFeedbackFn,
  listTermsFn,
  listUsersFn,
  resetUserPasswordFn,
  resolveFeedbackFn,
  revokeApiKeyFn,
  setTermArchivedFn,
  setUserBannedFn,
  submitFeedbackFn,
  updateTermFn,
  updateUserAuthFn,
} from "#/functions";
import { queryKeys } from "./keys_factory";

export type { GrantableSensitivity };

type Input<F extends (...args: never[]) => unknown> = NonNullable<Parameters<F>[0]>["data"];

export const DEFAULT_AUDIT_DAYS = 30;
export const AUDIT_PAGE_SIZE = 50;

export function usersQueryOptions(params?: AdminUsersListQuery) {
  return queryOptions({
    queryKey: queryKeys.users.list(params),
    queryFn: ({ signal }) => listUsersFn({ data: params, signal }),
  });
}

export function useCreateUserMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof createUserFn>) => createUserFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
    },
  });
}

export function useUpdateUserAuthMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof updateUserAuthFn>) => updateUserAuthFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export function useResetUserPasswordMutation() {
  return useMutation({
    mutationFn: (input: Input<typeof resetUserPasswordFn>) => resetUserPasswordFn({ data: input }),
  });
}

export function useSetUserBannedMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof setUserBannedFn>) => setUserBannedFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
    },
  });
}

export const governanceQueryOptions = queryOptions({
  queryKey: queryKeys.governance,
  queryFn: ({ signal }) => getGovernanceInfoFn({ signal }),
});

export function auditQueryOptions(
  params: AuditOverviewQuery = { days: DEFAULT_AUDIT_DAYS, limit: AUDIT_PAGE_SIZE, offset: 0 },
) {
  return queryOptions({
    queryKey: queryKeys.audit(params),
    queryFn: ({ signal }) => getAuditOverviewFn({ data: params, signal }),
  });
}

export const termsQueryOptions = queryOptions({
  queryKey: queryKeys.terms,
  queryFn: ({ signal }) => listTermsFn({ signal }),
});

function useTermsMutation<T, R>(run: (input: T) => Promise<R>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms });
      void queryClient.invalidateQueries({ queryKey: queryKeys.feedback.all });
    },
  });
}

export function useCreateTermMutation() {
  return useTermsMutation((input: Input<typeof createTermFn>) => createTermFn({ data: input }));
}

export function useUpdateTermMutation() {
  return useTermsMutation((input: Input<typeof updateTermFn>) => updateTermFn({ data: input }));
}

export function useSetTermArchivedMutation() {
  return useTermsMutation((input: Input<typeof setTermArchivedFn>) =>
    setTermArchivedFn({ data: input }),
  );
}

export function feedbackQueryOptions(params?: FeedbackListQuery) {
  return queryOptions({
    queryKey: queryKeys.feedback.list(params),
    queryFn: ({ signal }) => listFeedbackFn({ data: params, signal }),
  });
}

export function useSubmitFeedbackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof submitFeedbackFn>) => submitFeedbackFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.feedback.all });
    },
  });
}

export function useResolveFeedbackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof resolveFeedbackFn>) => resolveFeedbackFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.feedback.all });
    },
  });
}

export const apiKeysQueryOptions = queryOptions({
  queryKey: queryKeys.apiKeys,
  queryFn: ({ signal }) => listApiKeysFn({ signal }),
});

export function useCreateApiKeyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof createApiKeyFn>) => createApiKeyFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys });
    },
  });
}

export function useRevokeApiKeyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => revokeApiKeyFn({ data: { id } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys });
    },
  });
}
