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

/**
 * Four lifecycle roots partition every query key so auth/permission mutations purge or invalidate
 * the entire subject-data cache tree in one call without enumerating individual screens.
 */
export const queryRoots = {
  admin: ["admin"] as const,
  subjectData: ["subject-data"] as const,
  session: ["session"] as const,
  public: ["public"] as const,
} as const;

export const queryKeys = {
  // Public (unauthenticated) ---------------------------------------------------------------------
  oauthClient: (clientId: string, oauthQuery: string) =>
    ["public", "oauth-client", clientId, oauthQuery] as const,

  // Session & personal credentials ---------------------------------------------------------------
  session: ["session", "current"] as const,
  apiKeys: ["session", "api-keys"] as const,

  // Subject-scoped data plane (purged on sign-out and permission/pack changes) -------------------
  recentRuns: ["subject-data", "recent-runs"] as const,
  agentConfig: ["subject-data", "agent-config"] as const,
  units: ["subject-data", "units"] as const,
  personalMetrics: ["subject-data", "personal-metrics"] as const,
  metric: (id: string, version?: string) => ["subject-data", "units", id, version] as const,
  certification: (id: string, version: string) =>
    ["subject-data", "certification", id, version] as const,
  certificationPlan: (input: { metric_id: string } | undefined) =>
    ["subject-data", "certification-plan", input] as const,
  officialViews: ["subject-data", "official-views"] as const,
  workspace: ["subject-data", "workspace"] as const,
  orgDirectory: ["subject-data", "org-directory"] as const,
  visibleTerms: ["subject-data", "terms", "visible"] as const,
  artifacts: {
    all: ["subject-data", "artifacts"] as const,
    list: ["subject-data", "artifacts", "list"] as const,
    drift: (id: string) => ["subject-data", "artifacts", "drift", id] as const,
  },
  agentSessions: {
    all: ["subject-data", "agent-sessions"] as const,
    list: ["subject-data", "agent-sessions", "list"] as const,
    detail: (id: string) => ["subject-data", "agent-sessions", "detail", id] as const,
  },
  shownCards: {
    all: ["subject-data", "shown-cards"] as const,
    detail: (runId: string) => ["subject-data", "shown-cards", runId] as const,
  },
  boards: {
    all: ["subject-data", "boards"] as const,
    lists: ["subject-data", "boards", "list"] as const,
    list: (params: BoardListInput) => ["subject-data", "boards", "list", params] as const,
    details: ["subject-data", "boards", "detail"] as const,
    detail: (id: string) => ["subject-data", "boards", "detail", id] as const,
    tileRuns: (boardId: string) => ["subject-data", "boards", "tiles", boardId, "run"] as const,
    tileRun: (input: { board_id: string }) =>
      ["subject-data", "boards", "tiles", input.board_id, "run", input] as const,
    tileDrift: (boardId: string, tileId: string) =>
      ["subject-data", "boards", "tiles", boardId, "drift", tileId] as const,
  },

  // Admin control plane --------------------------------------------------------------------------
  users: {
    all: ["admin", "users"] as const,
    list: (params?: AdminUsersListQuery) => ["admin", "users", "list", params ?? {}] as const,
  },
  accessPacks: ["admin", "access-packs"] as const,
  adminOrgDirectory: ["admin", "org-directory"] as const,
  governance: ["admin", "governance"] as const,
  auditRoot: ["admin", "audit"] as const,
  audit: (params?: AuditOverviewQuery) => ["admin", "audit", params ?? {}] as const,
  terms: ["admin", "terms"] as const,
} as const;
