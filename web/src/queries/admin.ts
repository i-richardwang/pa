import type { AdminUsersListQuery, UsageSummaryQuery } from "@pa/semantic";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  createUserFn,
  getUsageSummaryFn,
  listUsersFn,
  resetUserPasswordFn,
  setUserBannedFn,
  updateUserAuthFn,
} from "#/functions";
import { queryKeys } from "./keys_factory";

type CreateUserInput = Parameters<typeof createUserFn>[0]["data"];
type UpdateUserAuthInput = Parameters<typeof updateUserAuthFn>[0]["data"];
type ResetUserPasswordInput = Parameters<typeof resetUserPasswordFn>[0]["data"];
type SetUserBannedInput = Parameters<typeof setUserBannedFn>[0]["data"];

export const DEFAULT_USAGE_DAYS = 30;
export const USAGE_LOGS_PAGE_SIZE = 50;

export function usageOverviewQueryOptions(days = DEFAULT_USAGE_DAYS) {
  return usageSummaryQueryOptions({ days, limit: 0 });
}

export function usageLogsQueryOptions(filters: Omit<UsageSummaryQuery, "limit"> = {}) {
  const { days = DEFAULT_USAGE_DAYS, offset = 0, ...rest } = filters;
  return usageSummaryQueryOptions({ ...rest, days, offset, limit: USAGE_LOGS_PAGE_SIZE });
}

function usageSummaryQueryOptions(params?: UsageSummaryQuery) {
  return queryOptions({
    queryKey: queryKeys.usage.summary(params),
    queryFn: ({ signal }) => getUsageSummaryFn({ data: params, signal }),
  });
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
    mutationFn: (input: CreateUserInput) => createUserFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
    },
  });
}

export function useUpdateUserAuthMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateUserAuthInput) => updateUserAuthFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
      void queryClient.invalidateQueries({ queryKey: queryKeys.session });
    },
  });
}

export function useResetUserPasswordMutation() {
  return useMutation({
    mutationFn: (input: ResetUserPasswordInput) => resetUserPasswordFn({ data: input }),
  });
}

export function useSetUserBannedMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SetUserBannedInput) => setUserBannedFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.users.all });
    },
  });
}
