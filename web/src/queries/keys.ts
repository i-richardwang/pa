import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { createApiKeyFn, listApiKeysFn, revokeApiKeyFn } from "#/functions";
import { queryKeys } from "./keys_factory";

type CreateApiKeyInput = Parameters<typeof createApiKeyFn>[0]["data"];
type RevokeApiKeyInput = Parameters<typeof revokeApiKeyFn>[0]["data"];

export const apiKeysQueryOptions = queryOptions({
  queryKey: queryKeys.apiKeys,
  queryFn: ({ signal }) => listApiKeysFn({ signal }),
});

export function useCreateApiKeyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateApiKeyInput) => createApiKeyFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys });
    },
  });
}

export function useRevokeApiKeyMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: RevokeApiKeyInput) => revokeApiKeyFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys });
    },
  });
}
