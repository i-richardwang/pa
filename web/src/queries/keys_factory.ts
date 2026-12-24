import type { AdminUsersListQuery } from "@pa/server/console-protocol";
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
  personalMetrics: ["personal-metrics"] as const,
  metric: (id: string, version?: string) => ["units", id, version] as const,
  certification: (id: string, version: string) => ["certification", id, version] as const,
  certificationPlan: (input: { metric_id: string } | undefined) =>
    ["certification-plan", input] as const,
  officialViews: ["official-views"] as const,
  workspace: ["workspace"] as const,
  orgDirectory: ["org-directory"] as const,
  artifacts: {
    all: ["artifacts"] as const,
    list: ["artifacts", "list"] as const,
    drift: (id: string) => ["artifacts", "drift", id] as const,
  },
  agentSessions: {
    all: ["agent-sessions"] as const,
    list: ["agent-sessions", "list"] as const,
    detail: (id: string) => ["agent-sessions", "detail", id] as const,
  },
  shownCards: {
    all: ["shown-cards"] as const,
    detail: (runId: string) => ["shown-cards", runId] as const,
  },
  boards: {
    all: ["boards"] as const,
    lists: ["boards", "list"] as const,
    list: (params: BoardListInput) => ["boards", "list", params] as const,
    details: ["boards", "detail"] as const,
    detail: (id: string) => ["boards", "detail", id] as const,
    tileRuns: (boardId: string) => ["boards", "tiles", boardId, "run"] as const,
    tileRun: (input: { board_id: string }) =>
      ["boards", "tiles", input.board_id, "run", input] as const,
    tileDrift: (boardId: string, tileId: string) =>
      ["boards", "tiles", boardId, "drift", tileId] as const,
  },
  users: {
    all: ["users"] as const,
    list: (params?: AdminUsersListQuery) => ["users", "list", params ?? {}] as const,
  },
  governance: ["governance"] as const,
  audit: (params?: AuditOverviewQuery) => ["audit", params ?? {}] as const,
  terms: ["terms"] as const,
  visibleTerms: ["terms", "visible"] as const,
  apiKeys: ["api-keys"] as const,
} as const;
