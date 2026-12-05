ALTER TABLE record_projection_audit ADD COLUMN source_kind TEXT NOT NULL DEFAULT '';
ALTER TABLE record_projection_audit ADD COLUMN source_id TEXT NOT NULL DEFAULT '';
ALTER TABLE record_projection_audit ADD COLUMN snapshot_fingerprint TEXT NOT NULL DEFAULT '';
ALTER TABLE record_projection_audit ADD COLUMN period_label TEXT NOT NULL DEFAULT '';
ALTER TABLE record_projection_audit ADD COLUMN is_summary INTEGER NOT NULL DEFAULT 0;
