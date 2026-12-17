CREATE TABLE kernel_unit (
  id TEXT NOT NULL,
  version TEXT NOT NULL,
  space TEXT NOT NULL CHECK(space IN ('personal','project','certified')),
  status TEXT NOT NULL CHECK(status IN ('draft','derived','certified')),
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  parent_id TEXT,
  parent_version TEXT,
  unit_json TEXT NOT NULL CHECK(json_valid(unit_json)),
  assertions_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(assertions_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(id, version)
);
CREATE INDEX kernel_unit_space ON kernel_unit(space, id, created_at DESC);
CREATE INDEX kernel_unit_owner ON kernel_unit(owner_id, space, created_at DESC);

CREATE TABLE kernel_artifact (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','shared')),
  logic_pin_json TEXT NOT NULL CHECK(json_valid(logic_pin_json)),
  vintage_pin_json TEXT NOT NULL CHECK(json_valid(vintage_pin_json)),
  clock_pin_json TEXT NOT NULL CHECK(json_valid(clock_pin_json)),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX kernel_artifact_owner ON kernel_artifact(owner_id, archived_at, updated_at DESC);
CREATE INDEX kernel_artifact_visibility ON kernel_artifact(visibility, archived_at, updated_at DESC);

-- payload_json 只保存已过 k 匿名门控的聚合结果，逐人明细不得落库。
CREATE TABLE kernel_run (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('certified','fork','compose')),
  trust_badge TEXT NOT NULL CHECK(trust_badge IN ('certified','derived','draft')),
  unit_id TEXT NOT NULL,
  unit_version TEXT NOT NULL,
  publication_version TEXT NOT NULL,
  unit_json TEXT NOT NULL CHECK(json_valid(unit_json)),
  clock_json TEXT NOT NULL CHECK(json_valid(clock_json)),
  params_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(params_json)),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL
);
CREATE INDEX kernel_run_user ON kernel_run(user_id, created_at DESC);
CREATE INDEX kernel_run_expiry ON kernel_run(expires_at);

CREATE TABLE kernel_audit_log (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  run_id TEXT,
  unit_id TEXT,
  unit_version TEXT,
  publication_version TEXT,
  sensitivity_tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(sensitivity_tags_json)),
  suppressed_cell_count INTEGER NOT NULL DEFAULT 0,
  censored_count INTEGER NOT NULL DEFAULT 0,
  row_count INTEGER,
  outcome TEXT NOT NULL CHECK(outcome IN ('ok','error')),
  error_code TEXT,
  duration_ms INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
