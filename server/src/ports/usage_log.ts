export type UsageSummary = {
  row_count?: number;
  has_more?: boolean;
  term_count?: number;
  unmatched_terms?: string[];
};

export const USAGE_LOG_RETENTION_DAYS = 90;

export type UsageRecord = UsageSummary & {
  caller: string;
  tool: string;
  title?: string;
  outcome: "ok" | "error";
  error?: string;
  duration_ms: number;
  analysis_id?: string;
  view_id?: string;
  query_fingerprint?: string;
  derived_formulas?: string[];
};

export type UsageLog = {
  log(record: UsageRecord): Promise<void>;
  removeExpired(): number;
};
