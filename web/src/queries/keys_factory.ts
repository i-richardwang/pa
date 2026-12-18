import type { AdminUsersListQuery, FeedbackListQuery } from "@pa/kernel/protocol";
import type { DefaultOptions } from "@tanstack/react-query";
import type { AuditOverviewQuery, BoardListInput } from "#/functions";
import { normalizeAppError } from "#/lib/errors";

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 413, 422, 503]);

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
  studio: ["studio"] as const,
  units: ["units"] as const,
  officialViews: ["official-views"] as const,
  dimensionValues: (sourceIds: readonly string[], column: string, orgKey: string) =>
    ["dimension-values", [...sourceIds].sort().join(","), column, orgKey] as const,
  workspace: ["workspace"] as const,
  orgDirectory: ["org-directory"] as const,
  card: (runId: string) => ["card", runId] as const,
  artifacts: {
    all: ["artifacts"] as const,
    list: ["artifacts", "list"] as const,
  },
  agentSessions: {
    all: ["agent-sessions"] as const,
    list: ["agent-sessions", "list"] as const,
    detail: (id: string) => ["agent-sessions", "detail", id] as const,
  },
  boards: {
    all: ["boards"] as const,
    lists: ["boards", "list"] as const,
    list: (params: BoardListInput) => ["boards", "list", params] as const,
    details: ["boards", "detail"] as const,
    detail: (id: string) => ["boards", "detail", id] as const,
    tiles: (boardId: string) => ["boards", "tiles", boardId] as const,
  },
  users: {
    all: ["users"] as const,
    list: (params?: AdminUsersListQuery) => ["users", "list", params ?? {}] as const,
  },
  governance: ["governance"] as const,
  audit: (params?: AuditOverviewQuery) => ["audit", params ?? {}] as const,
  terms: ["terms"] as const,
  feedback: {
    all: ["feedback"] as const,
    list: (params?: FeedbackListQuery) => ["feedback", "list", params ?? {}] as const,
  },
  apiKeys: ["api-keys"] as const,
} as const;
