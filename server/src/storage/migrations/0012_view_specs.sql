CREATE TABLE kernel_run_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('certified','fork','compose','view')),
  trust_badge TEXT NOT NULL CHECK(trust_badge IN ('certified','derived','draft')),
  unit_id TEXT NOT NULL,
  unit_version TEXT NOT NULL,
  publication_version TEXT NOT NULL,
  unit_json TEXT NOT NULL CHECK(json_valid(unit_json)),
  clock_json TEXT NOT NULL CHECK(json_valid(clock_json)),
  params_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(params_json)),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  viewer_json TEXT CHECK(viewer_json IS NULL OR json_valid(viewer_json)),
  governance_json TEXT CHECK(governance_json IS NULL OR json_valid(governance_json)),
  view_spec_json TEXT CHECK(view_spec_json IS NULL OR json_valid(view_spec_json))
);

INSERT INTO kernel_run_next (id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, created_at, expires_at, viewer_json, governance_json)
SELECT id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, created_at, expires_at, viewer_json, governance_json FROM kernel_run;
DROP TABLE kernel_run;
ALTER TABLE kernel_run_next RENAME TO kernel_run;
CREATE INDEX kernel_run_user ON kernel_run(user_id, created_at DESC);
CREATE INDEX kernel_run_expiry ON kernel_run(expires_at);

ALTER TABLE kernel_artifact ADD COLUMN view_spec_json TEXT CHECK(view_spec_json IS NULL OR json_valid(view_spec_json));
