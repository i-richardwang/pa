ALTER TABLE query_run ADD COLUMN workbench_session_id TEXT;
CREATE INDEX query_run_user_workbench_session ON query_run (user_id, workbench_session_id);
CREATE INDEX export_audit_run ON export_audit (run_id);
