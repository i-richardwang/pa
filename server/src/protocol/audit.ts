import type { CanonicalHybridUnit, Scalar, ViewSpec } from "@pa/kernel/protocol";

/**
 * A view as an audit entry keeps it: what was asked, resolved far enough to be read without the run
 * it produced. Never result rows, a reading or a viewer, and no title but those a `recipe` spells
 * out. A view refused before it composed keeps what had resolved: a metric may lack its version,
 * and the view its `logic_digest`.
 */
export interface AuditedView {
  /** Each metric at the version it resolved to; a parameter left out took that version's default. */
  metrics: ViewSpec["metrics"];
  group_by?: string[];
  filters?: NonNullable<ViewSpec["filters"]>;
  org_scope?: NonNullable<ViewSpec["org_scope"]>;
  sort?: NonNullable<ViewSpec["sort"]>;
  limit?: number;
  /** The observation points the clock resolved to, `latest` included. */
  clock_points: string[];
  /** The whole definition of a metric nobody named, which no unit table can look up later. */
  recipe?: CanonicalHybridUnit;
  logic_digest?: string;
}

export interface AuditedCard {
  view: AuditedView;
  /**
   * The side a comparison was measured against, as the fields in which it differs from `view`;
   * `null` where it has nothing in a field `view` fills.
   */
  reference?: { [K in keyof AuditedView]?: AuditedView[K] | null };
}

/** What one audited action asked the kernel for. */
export type AuditRequest =
  | ({ kind: "view" } & AuditedCard)
  /** A card's total broken down; `dimensions` were named by the caller or are those it tried. */
  | ({ kind: "attribution"; measure?: string; dimensions?: string[] } & AuditedCard)
  | {
      kind: "records";
      view: AuditedView;
      measure?: string;
      scope?: "cell" | "overall";
      cell_coordinates: Record<string, Scalar>;
      clock_label?: string;
      offset: number;
      limit: number;
      /** Whether the records were searched; the search text itself is never kept. */
      searched: boolean;
    }
  | {
      kind: "dimension_values";
      column: string;
      sources: string[];
      org_scope?: NonNullable<ViewSpec["org_scope"]>;
    }
  | {
      kind: "access_pack";
      pack_name: string;
      revision: number;
      source_count?: number;
    };

export interface AuditCounts {
  count: number;
  errors: number;
  avg_duration_ms: number;
}

export interface AuditLogEntry {
  user_name?: string;
  user_email?: string;
  id: number;
  user_id: string;
  action: string;
  /** Surface the action arrived through; absent for entries recorded before channels existed. */
  channel?: "mcp" | "agent" | "web";
  /** Set when the host made the call itself rather than a model or a user. */
  source?: "host_grounding";
  /** The agent proposal the action carried out once the user confirmed it. */
  proposal_id?: string;
  /** The board, view, user or access pack the action targeted. */
  target_id?: string;
  target_title?: string;
  run_id?: string;
  unit_id?: string;
  unit_title?: string;
  unit_version?: string;
  /** Resolved metric titles keyed by `unit_id` for metrics referenced in `request`. */
  metric_titles?: Record<string, string>;
  publication_version?: string;
  /** Sources read by the action; `null` for historical entries recorded before source tracking. */
  accessed_sources: string[] | null;
  suppressed_cell_count: number;
  /** An exclusion was recorded. An absent record cannot prove the opposite. */
  has_censored_samples?: true;
  row_count: number | null;
  outcome: "ok" | "error";
  error_code: string | null;
  duration_ms: number | null;
  /** What the action asked for, readable after the runs it produced have expired. */
  request?: AuditRequest;
  created_at: string;
}

type FrictionGroup = {
  action: string;
  channel: AuditLogEntry["channel"] | null;
  count: number;
  last_seen: string;
};

/**
 * Where callers asked for something the kernel does not have or found nothing, most frequent first.
 * Groups carry identifiers only: what was typed into a search is never recorded. Calls the host made
 * on its own are left out.
 */
export interface AuditFriction {
  /** `target` is the metric, view or board that was named, when the entry kept one. */
  unknown_references: (FrictionGroup & {
    error_code: string | null;
    target: string | null;
    target_title?: string;
  })[];
  empty_queries: (FrictionGroup & { unit_id: string | null; unit_title?: string })[];
  zero_hit_searches: FrictionGroup[];
}

export interface KernelAuditOverview {
  overview: AuditCounts & { active_users: number };
  by_user: (AuditCounts & { user_id: string; user_name?: string; user_email?: string })[];
  by_action: (AuditCounts & { action: string })[];
  error_groups: { action: string; error_code: string | null; count: number; last_seen: string }[];
  friction: AuditFriction;
  recent: AuditLogEntry[];
  recent_total: number;
  /** Live catalog source titles keyed by source id. */
  source_titles: Record<string, string>;
}

/** The newest audit entries of a scope for export; `truncated` when the scope holds more. */
export interface KernelAuditExport {
  entries: AuditLogEntry[];
  total: number;
  truncated: boolean;
  /** Live catalog source titles keyed by source id. */
  source_titles: Record<string, string>;
}
