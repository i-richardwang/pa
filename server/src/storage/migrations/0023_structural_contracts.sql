-- 运行与对话按旧口径叙述与旧差异保存，视图锁定的逻辑摘要按旧算法计算，两者都无法改写或原样重算，
-- 连同展示它们的看板一并清空。账号、API 密钥、指标与审计不受影响。
DELETE FROM kernel_attribution_run;
DELETE FROM kernel_attribution;
DELETE FROM kernel_agent_turn_run;
DELETE FROM kernel_agent_turn;
DELETE FROM kernel_agent_session;
DELETE FROM kernel_run_comparison;
DELETE FROM kernel_run;
DELETE FROM kernel_board_tile;
DELETE FROM kernel_board;
DELETE FROM kernel_artifact;

-- 运行只保存算出的值，标题、信任状态、口径与差异在读取时按当时账号的权限重新给出；归因同样只保存拆解结果。
ALTER TABLE kernel_run RENAME COLUMN payload_json TO values_json;
ALTER TABLE kernel_run DROP COLUMN trust_badge;

-- 会话记录产生它的完整授权，角色也在其中：降级后的账号不能再读此前的对话。
ALTER TABLE kernel_agent_session RENAME COLUMN viewer_json TO grant_json;

-- 可读范围由会话统一记录，随旧轮次一起失去来源的逐轮记录不再保留。
ALTER TABLE kernel_agent_turn DROP COLUMN viewer_json;

-- 提案只保存请求与其摘要：写入内容在打开和提交时按当前账号重新解析，title 仅供已办结或无法解析的提案展示。
DROP TABLE kernel_agent_proposal;
CREATE TABLE kernel_agent_proposal (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES kernel_agent_session(id) ON DELETE CASCADE,
  turn_id INTEGER NOT NULL REFERENCES kernel_agent_turn(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  effect TEXT NOT NULL CHECK(effect IN ('mutate', 'destructive')),
  title TEXT NOT NULL,
  input_json TEXT NOT NULL CHECK(json_valid(input_json)),
  digest TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'executing', 'executed', 'dismissed', 'expired')),
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  error_message TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX kernel_agent_proposal_turn ON kernel_agent_proposal(session_id, turn_id);
CREATE INDEX kernel_agent_proposal_user ON kernel_agent_proposal(user_id, status);

-- 血缘只指向父版本，差异由两个版本实时比较得出。
UPDATE kernel_unit SET unit_json = json_remove(unit_json, '$.lineage.patch_summary')
WHERE json_type(unit_json, '$.lineage.patch_summary') IS NOT NULL;

-- 认证依据与指标定义分开保存，仅管理员可读：每项写明单元格、冻结时点、完整参数与组织范围，
-- org_scope_json 是认证人当时可见的组织范围。
CREATE TABLE kernel_certification (
  unit_id TEXT NOT NULL,
  unit_version TEXT NOT NULL,
  logic_digest TEXT NOT NULL,
  certified_by TEXT NOT NULL,
  certified_at TEXT NOT NULL,
  publication_version TEXT NOT NULL,
  org_scope_json TEXT NOT NULL CHECK(json_valid(org_scope_json)),
  evidence_json TEXT NOT NULL CHECK(json_valid(evidence_json)),
  PRIMARY KEY (unit_id, unit_version),
  FOREIGN KEY (unit_id, unit_version) REFERENCES kernel_unit(id, version) ON DELETE CASCADE
);
