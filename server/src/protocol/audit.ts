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
  /** The board or view the action changed. */
  target_id?: string;
  run_id?: string;
  unit_id?: string;
  unit_version?: string;
  publication_version?: string;
  sensitivity_tags: string[];
  suppressed_cell_count: number;
  censored_count: number;
  row_count: number | null;
  outcome: "ok" | "error";
  error_code: string | null;
  duration_ms: number | null;
  created_at: string;
}

export interface KernelAuditOverview {
  overview: AuditCounts & { active_users: number };
  by_user: (AuditCounts & { user_id: string; user_name?: string; user_email?: string })[];
  by_action: (AuditCounts & { action: string })[];
  error_groups: { action: string; error_code: string | null; count: number; last_seen: string }[];
  recent: AuditLogEntry[];
  recent_total: number;
}

/** The newest audit entries of a scope for export; `truncated` when the scope holds more. */
export interface KernelAuditExport {
  entries: AuditLogEntry[];
  total: number;
  truncated: boolean;
}
