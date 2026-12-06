ALTER TABLE query_run ADD COLUMN source TEXT NOT NULL DEFAULT 'explore' CHECK(source IN ('explore','mcp','report','board'));
ALTER TABLE query_run ADD COLUMN title TEXT;
CREATE INDEX query_run_user_source_created ON query_run (user_id, source, created_at DESC);

ALTER TABLE usage_log ADD COLUMN subject_label TEXT;
ALTER TABLE usage_log ADD COLUMN unmatched_count INTEGER NOT NULL DEFAULT 0 CHECK(unmatched_count >= 0);
ALTER TABLE usage_log ADD COLUMN error_code TEXT;
ALTER TABLE usage_log ADD COLUMN error_summary TEXT;
ALTER TABLE usage_log ADD COLUMN row_count INTEGER CHECK(row_count >= 0);
ALTER TABLE usage_log ADD COLUMN truncated INTEGER NOT NULL DEFAULT 0 CHECK(truncated IN (0,1));

ALTER TABLE record_projection_audit ADD COLUMN source_reference_id TEXT;
