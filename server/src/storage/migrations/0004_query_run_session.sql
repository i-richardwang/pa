ALTER TABLE query_run ADD COLUMN session_id TEXT;
CREATE INDEX query_run_user_session ON query_run (user_id, session_id);
CREATE INDEX export_audit_run ON export_audit (run_id);
