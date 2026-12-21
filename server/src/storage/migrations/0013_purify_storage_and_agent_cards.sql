DROP TABLE IF EXISTS export_ticket;
DROP TABLE IF EXISTS report_revision;
DROP TABLE IF EXISTS report;
DROP TABLE IF EXISTS board;
DROP TABLE IF EXISTS query_run;
DROP TABLE IF EXISTS usage_log;
DROP TABLE IF EXISTS record_projection_audit;
DROP TABLE IF EXISTS export_audit;
DROP TABLE IF EXISTS feedback;

ALTER TABLE user_authorization ADD COLUMN allow_drilldown INTEGER NOT NULL DEFAULT 0 CHECK(allow_drilldown IN (0, 1));
UPDATE user_authorization SET
  allow_drilldown = role = 'admin' OR sensitive_scopes_json LIKE '%"restricted_detail"%',
  sensitive_scopes_json = (SELECT json_group_array(value) FROM json_each(sensitive_scopes_json)
    WHERE value NOT IN ('restricted_detail', 'restricted_metrics'));

ALTER TABLE kernel_board ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS kernel_audit_log_created ON kernel_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS kernel_audit_log_user ON kernel_audit_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS kernel_audit_log_action ON kernel_audit_log(action, created_at DESC);
CREATE INDEX IF NOT EXISTS kernel_board_visibility ON kernel_board(visibility, archived_at, updated_at DESC);
CREATE INDEX IF NOT EXISTS kernel_board_tile_artifact ON kernel_board_tile(artifact_id);

CREATE TABLE kernel_agent_card (
  id INTEGER PRIMARY KEY,
  turn_id INTEGER NOT NULL REFERENCES kernel_agent_turn(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  presented INTEGER NOT NULL DEFAULT 1 CHECK(presented IN (0,1)),
  unit_json TEXT NOT NULL CHECK(json_valid(unit_json)),
  view_spec_json TEXT,
  clock_json TEXT NOT NULL,
  params_json TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  viewer_json TEXT,
  governance_json TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX kernel_agent_card_turn ON kernel_agent_card(turn_id, position);

ALTER TABLE kernel_agent_turn ADD COLUMN tool_summary TEXT;
INSERT INTO kernel_agent_card(turn_id,run_id,position,presented,unit_json,view_spec_json,clock_json,params_json,payload_json,viewer_json,governance_json,created_at)
SELECT t.id,r.id,j.key,j.type='text',r.unit_json,r.view_spec_json,r.clock_json,r.params_json,r.payload_json,r.viewer_json,r.governance_json,r.created_at
FROM kernel_agent_turn t JOIN kernel_agent_session s ON s.id=t.session_id
JOIN json_each(t.run_ids_json) j
JOIN kernel_run r ON r.user_id=s.user_id AND r.id=CASE WHEN j.type='text' THEN j.value ELSE json_extract(j.value,'$.hidden') END
WHERE t.role='assistant';
