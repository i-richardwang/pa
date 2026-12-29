import type { AdminUsersListQuery } from "@pa/server/console-protocol";
import { type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  type AuditExportQuery,
  type AuditOverviewQuery,
  createAccessPackFn,
  createApiKeyFn,
  createTermFn,
  createUserFn,
  deleteAccessPackFn,
  exportAuditEntriesFn,
  getAdminOrgDirectoryFn,
  getAuditOverviewFn,
  getGovernanceInfoFn,
  listAccessPacksFn,
  listApiKeysFn,
  listTermsFn,
  listUsersFn,
  resetUserPasswordFn,
  revokeApiKeyFn,
  revokeUserCredentialsFn,
  setTermArchivedFn,
  setUserBannedFn,
  updateAccessPackFn,
  updateTermFn,
  updateUserAuthFn,
} from "#/functions";
import { queryKeys, queryRoots } from "./keys_factory";

type Input<F extends (...args: never[]) => unknown> = NonNullable<Parameters<F>[0]>["data"];

export const DEFAULT_AUDIT_DAYS = 30;
export const AUDIT_PAGE_SIZE = 50;

/**
 * Cancels in-flight subject-data requests, purges inactive caches, resets and refetches active
 * subject-data views, and refreshes affected control-plane caches.
 */
export async function invalidateAccessDependentQueries(queryClient: QueryClient): Promise<void> {
  await queryClient.cancelQueries({ queryKey: queryRoots.subjectData });
  queryClient.removeQueries({ queryKey: queryRoots.subjectData, type: "inactive" });
  await queryClient.resetQueries({ queryKey: queryRoots.subjectData, type: "active" });
  await Promise.all(
    [
      queryKeys.session,
      queryKeys.accessPacks,
      queryKeys.users.all,
      queryKeys.governance,
      queryKeys.auditRoot,
    ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
  );
}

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
      void queryClient.invalidateQueries({ queryKey: queryKeys.accessPacks });
      void queryClient.invalidateQueries({ queryKey: queryKeys.auditRoot });
    },
  });
}

export function useUpdateUserAuthMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof updateUserAuthFn>) => updateUserAuthFn({ data: input }),
    onSuccess: () => invalidateAccessDependentQueries(queryClient),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.accessPacks });
    },
  });
}

export const accessPacksQueryOptions = queryOptions({
  queryKey: queryKeys.accessPacks,
  queryFn: ({ signal }) => listAccessPacksFn({ signal }),
});

export const adminOrgDirectoryQueryOptions = queryOptions({
  queryKey: queryKeys.adminOrgDirectory,
  queryFn: ({ signal }) => getAdminOrgDirectoryFn({ signal }),
});

export function useCreateAccessPackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof createAccessPackFn>) => createAccessPackFn({ data: input }),
    onSuccess: () => invalidateAccessDependentQueries(queryClient),
  });
}

export function useUpdateAccessPackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof updateAccessPackFn>) => updateAccessPackFn({ data: input }),
    onSuccess: () => invalidateAccessDependentQueries(queryClient),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.accessPacks });
    },
  });
}

export function useDeleteAccessPackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof deleteAccessPackFn>) => deleteAccessPackFn({ data: input }),
    onSuccess: () => invalidateAccessDependentQueries(queryClient),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.accessPacks });
    },
  });
}

export function useResetUserPasswordMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof resetUserPasswordFn>) => resetUserPasswordFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auditRoot });
    },
  });
}

export function useSetUserBannedMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof setUserBannedFn>) => setUserBannedFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.auditRoot });
    },
  });
}

export function useRevokeUserCredentialsMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: Input<typeof revokeUserCredentialsFn>) =>
      revokeUserCredentialsFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auditRoot });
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
      void queryClient.invalidateQueries({ queryKey: queryKeys.visibleTerms });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.terms });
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

/** Every audit entry of a filter in one bounded request, for CSV export. */
export function auditEntries(scope: AuditExportQuery) {
  return exportAuditEntriesFn({ data: scope });
}
