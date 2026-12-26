-- 角色收窄为 user/admin，业务数据权限改由数据权限包（access_pack + user_access_pack）授予。
CREATE TABLE user_authorization_new (
  user_id TEXT PRIMARY KEY NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('user', 'admin')),
  org_scope_json TEXT NOT NULL CHECK(json_valid(org_scope_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO user_authorization_new (user_id, role, org_scope_json, revision, updated_at)
SELECT
  user_id,
  CASE WHEN role = 'admin' THEN 'admin' ELSE 'user' END,
  org_scope_json,
  1,
  updated_at
FROM user_authorization;
DROP TABLE user_authorization;
ALTER TABLE user_authorization_new RENAME TO user_authorization;

CREATE TABLE access_pack (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  sources_json TEXT NOT NULL CHECK(json_valid(sources_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE access_pack_revision_floor (
  pack_id TEXT PRIMARY KEY NOT NULL,
  min_next_revision INTEGER NOT NULL CHECK(min_next_revision > 1)
);

CREATE TABLE user_access_pack (
  user_id TEXT NOT NULL,
  pack_id TEXT NOT NULL REFERENCES access_pack(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, pack_id)
);
CREATE INDEX user_access_pack_pack ON user_access_pack (pack_id);

ALTER TABLE business_term ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0);
ALTER TABLE kernel_audit_log ADD COLUMN accessed_sources_json TEXT CHECK(accessed_sources_json IS NULL OR json_valid(accessed_sources_json));
ALTER TABLE kernel_certification ADD COLUMN evidence_governance_json TEXT CHECK(evidence_governance_json IS NULL OR json_valid(evidence_governance_json));

-- 瞬态运行与会话记录按旧权限快照保存，升级后清理；指标、视图、看板、术语与审计保留。
DELETE FROM kernel_agent_proposal;
DELETE FROM kernel_agent_turn_run;
DELETE FROM kernel_agent_turn;
DELETE FROM kernel_agent_session;
DELETE FROM kernel_attribution_run;
DELETE FROM kernel_attribution;
DELETE FROM kernel_run_presentation;
DELETE FROM kernel_run_comparison;
DELETE FROM kernel_run;

-- 归并遗留的 project 空间至 personal，保持两空间契约一致。
UPDATE kernel_unit
SET space = 'personal',
    unit_json = json_set(unit_json, '$.space', 'personal')
WHERE space = 'project' OR json_extract(unit_json, '$.space') = 'project';
