import type { FeedbackGroupDto, PrincipalDto } from "@pa/semantic";
import type { DefaultOptions } from "@tanstack/react-query";
import { normalizeAppError } from "#/lib/errors";

export type AssetListParams = {
  scope?: "all" | "mine" | "official" | "archived";
  search?: string;
};

export type DimensionValuesParams = {
  dimension: string;
  search?: string;
  limit?: number;
};

type QueryRunsListParams = {
  limit?: number;
  from?: string;
  to?: string;
};

export type TermsListParams = {
  scope?: "catalog" | "admin";
};

export type FeedbackListParams = {
  status?: FeedbackGroupDto["status"];
};

export type UsageSummaryParams = {
  days?: number;
  search?: string;
  user_id?: string;
  capability?: string;
};

export type UsersListParams = {
  search?: string;
  role?: PrincipalDto["role"];
  sort?: "created_at" | "name" | "email" | "role";
  order?: "asc" | "desc";
  page?: number;
  page_size?: number;
};

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 422]);

export const queryDefaults: DefaultOptions = {
  queries: {
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: (failureCount, error) => {
      const normalized = normalizeAppError(error);
      if (NON_RETRYABLE_STATUSES.has(normalized.status)) return false;
      return failureCount < 2;
    },
  },
  mutations: {
    retry: false,
  },
};

export const queryKeys = {
  session: ["session"] as const,
  oauthClient: (clientId: string, oauthQuery: string) =>
    ["oauth-client", clientId, oauthQuery] as const,
  catalog: ["catalog"] as const,
  dimensionValues: (params: DimensionValuesParams) =>
    ["dimension-values", params.dimension, params.search ?? "", params.limit ?? 200] as const,
  queryRuns: {
    all: ["query-runs"] as const,
    list: (params?: QueryRunsListParams) => ["query-runs", "list", params ?? {}] as const,
    detail: (runId: string) => ["query-runs", "detail", runId] as const,
  },
  reports: {
    all: ["reports"] as const,
    list: (params?: AssetListParams) => ["reports", "list", params ?? {}] as const,
    detail: (id: string) => ["reports", "detail", id] as const,
    versions: (id: string) => ["reports", "versions", id] as const,
  },
  boards: {
    all: ["boards"] as const,
    list: (params?: AssetListParams) => ["boards", "list", params ?? {}] as const,
    detail: (id: string) => ["boards", "detail", id] as const,
  },
  terms: {
    all: ["terms"] as const,
    list: (params?: TermsListParams) => ["terms", "list", params?.scope ?? "catalog"] as const,
  },
  feedback: {
    all: ["feedback"] as const,
    list: (params?: FeedbackListParams) => ["feedback", "list", params?.status ?? "all"] as const,
  },
  usage: {
    all: ["usage"] as const,
    summary: (params?: UsageSummaryParams) => ["usage", "summary", params ?? {}] as const,
  },
  users: {
    all: ["users"] as const,
    list: (params?: UsersListParams) => ["users", "list", params ?? {}] as const,
  },
  apiKeys: ["api-keys"] as const,
} as const;
