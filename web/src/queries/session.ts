import { queryOptions } from "@tanstack/react-query";
import { getPublicOAuthClientFn, getSessionFn } from "#/functions";
import { queryKeys } from "./keys_factory";

type PublicOAuthClientInput = Parameters<typeof getPublicOAuthClientFn>[0]["data"];

export const sessionQueryOptions = queryOptions({
  queryKey: queryKeys.session,
  queryFn: ({ signal }) => getSessionFn({ signal }),
  staleTime: 5 * 60_000,
});

export function publicOAuthClientQueryOptions(params: PublicOAuthClientInput) {
  return queryOptions({
    queryKey: queryKeys.oauthClient(params.client_id, params.oauth_query),
    queryFn: ({ signal }) => getPublicOAuthClientFn({ data: params, signal }),
    retry: false,
    gcTime: 0,
    staleTime: 0,
  });
}
