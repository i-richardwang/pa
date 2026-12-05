CREATE TABLE user_authorization (
  user_id TEXT PRIMARY KEY NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('viewer','analyst','admin')),
  org_scope_json TEXT NOT NULL CHECK(json_valid(org_scope_json)),
  sensitive_scopes_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sensitive_scopes_json)),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE query_run (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  query_ir_json TEXT NOT NULL CHECK(json_valid(query_ir_json)),
  metadata_json TEXT NOT NULL CHECK(json_valid(metadata_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL
);
CREATE INDEX query_run_user_created ON query_run (user_id, created_at DESC);
CREATE INDEX query_run_expires ON query_run (expires_at);

CREATE TABLE report (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','shared')),
  is_official INTEGER NOT NULL DEFAULT 0 CHECK(is_official IN (0,1)),
  query_ir_json TEXT NOT NULL CHECK(json_valid(query_ir_json)),
  presentation_json TEXT NOT NULL CHECK(json_valid(presentation_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX report_owner_list ON report (owner_id, archived_at, updated_at DESC);
CREATE INDEX report_shared_list ON report (visibility, archived_at, updated_at DESC);

CREATE TABLE report_revision (
  report_id TEXT NOT NULL REFERENCES report(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK(revision > 0),
  editor_id TEXT NOT NULL,
  name TEXT NOT NULL,
  query_ir_json TEXT NOT NULL CHECK(json_valid(query_ir_json)),
  presentation_json TEXT NOT NULL CHECK(json_valid(presentation_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(report_id, revision)
);

CREATE TABLE board (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','shared')),
  is_official INTEGER NOT NULL DEFAULT 0 CHECK(is_official IN (0,1)),
  default_filters_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(default_filters_json)),
  tiles_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tiles_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX board_owner_list ON board (owner_id, archived_at, updated_at DESC);
CREATE INDEX board_shared_list ON board (visibility, archived_at, updated_at DESC);

CREATE TABLE business_term (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  definition TEXT NOT NULL,
  context TEXT,
  aliases_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(aliases_json)),
  members_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(members_json)),
  archived_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE feedback (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  topic_key TEXT NOT NULL,
  ask TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','accepted','rejected')),
  note TEXT,
  resolved_by TEXT,
  resolved_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX feedback_topic ON feedback (topic_key);
CREATE INDEX feedback_created ON feedback (created_at DESC);

CREATE TABLE export_ticket (
  token_hash TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES query_run(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE INDEX export_ticket_expires ON export_ticket (expires_at);

CREATE TABLE usage_log (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('ok','error')),
  duration_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX usage_log_created ON usage_log (created_at DESC);

CREATE TABLE record_projection_audit (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_id TEXT NOT NULL,
  snapshot_fingerprint TEXT NOT NULL,
  period_label TEXT NOT NULL,
  is_summary INTEGER NOT NULL,
  record_set TEXT NOT NULL,
  metric_id TEXT NOT NULL,
  coordinates_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(coordinates_json)),
  outcome TEXT NOT NULL CHECK(outcome IN ('ok','error')),
  row_count INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX record_projection_audit_run ON record_projection_audit (run_id, created_at DESC);

CREATE TABLE export_audit (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK(outcome IN ('created','downloaded','error')),
  row_count INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
