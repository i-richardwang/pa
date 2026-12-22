-- 轮次在后台运行：状态、租约与失败原因随轮次保存，客户端断开不影响执行。
ALTER TABLE kernel_agent_turn ADD COLUMN status TEXT NOT NULL DEFAULT 'completed' CHECK(status IN ('running', 'completed', 'failed', 'cancelled'));
-- 过程轴（思考、旁白、工具）与结论轴分开保存；brief_json 只存分块骨架与引用，正文仍在 content。
ALTER TABLE kernel_agent_turn ADD COLUMN trace_json TEXT CHECK(trace_json IS NULL OR json_valid(trace_json));
ALTER TABLE kernel_agent_turn ADD COLUMN brief_json TEXT CHECK(brief_json IS NULL OR json_valid(brief_json));
ALTER TABLE kernel_agent_turn ADD COLUMN lease_expires_at TEXT;
ALTER TABLE kernel_agent_turn ADD COLUMN idempotency_key TEXT;
ALTER TABLE kernel_agent_turn ADD COLUMN error_code TEXT;
ALTER TABLE kernel_agent_turn ADD COLUMN error_message TEXT;
CREATE UNIQUE INDEX kernel_agent_turn_one_running ON kernel_agent_turn(session_id) WHERE role = 'assistant' AND status = 'running';
CREATE UNIQUE INDEX kernel_agent_turn_idempotency ON kernel_agent_turn(session_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- 轮次引用的运行同时是会话的证据账本：同一张卡片在一个会话内只有一个编号，presented 表示曾向用户展示。
ALTER TABLE kernel_agent_turn_run ADD COLUMN handle TEXT;
ALTER TABLE kernel_agent_turn_run ADD COLUMN presented INTEGER NOT NULL DEFAULT 0 CHECK(presented IN (0, 1));
CREATE UNIQUE INDEX kernel_agent_turn_run_handle ON kernel_agent_turn_run(turn_id, handle) WHERE handle IS NOT NULL;

CREATE TEMP TABLE turn_reference AS
SELECT t.session_id, t.id AS turn_id, j.key AS position,
       CASE j.type WHEN 'object' THEN json_extract(j.value, '$.hidden') ELSE j.value END AS card_id,
       j.type <> 'object' AS presented,
       EXISTS (
         SELECT 1 FROM kernel_agent_turn_run r
         WHERE r.turn_id = t.id
           AND coalesce(r.comparison_id, r.run_id) = CASE j.type WHEN 'object' THEN json_extract(j.value, '$.hidden') ELSE j.value END
       ) AS retained
FROM kernel_agent_turn t JOIN json_each(t.run_ids_json) j;

CREATE TEMP TABLE session_evidence AS
SELECT session_id, card_id, 'E' || row_number() OVER (PARTITION BY session_id ORDER BY turn_id, position) AS handle
FROM (
  SELECT session_id, card_id, turn_id, position,
         row_number() OVER (PARTITION BY session_id, card_id ORDER BY turn_id, position) AS occurrence
  FROM turn_reference WHERE retained
)
WHERE occurrence = 1;

UPDATE kernel_agent_turn_run
SET handle = (
      SELECT e.handle FROM turn_reference x
      JOIN session_evidence e ON e.session_id = x.session_id AND e.card_id = x.card_id
      WHERE x.turn_id = kernel_agent_turn_run.turn_id
        AND x.card_id = coalesce(kernel_agent_turn_run.comparison_id, kernel_agent_turn_run.run_id)
      LIMIT 1
    ),
    presented = coalesce((
      SELECT max(x.presented) FROM turn_reference x
      WHERE x.turn_id = kernel_agent_turn_run.turn_id
        AND x.card_id = coalesce(kernel_agent_turn_run.comparison_id, kernel_agent_turn_run.run_id)
    ), 0);

-- 引用的运行已不在库中的轮次无从核对权限：清空其权限快照，读取时始终按不可验证隐藏。
UPDATE kernel_agent_turn SET viewer_json = 'null'
WHERE id IN (SELECT turn_id FROM turn_reference WHERE NOT retained);
DROP TABLE session_evidence;
DROP TABLE turn_reference;
ALTER TABLE kernel_agent_turn DROP COLUMN run_ids_json;

-- 智能体的写操作只形成提案，由用户确认后以本人身份执行；resolved_at 在执行中记录开始时间。
CREATE TABLE kernel_agent_proposal (
  id TEXT PRIMARY KEY NOT NULL,
  session_id TEXT NOT NULL REFERENCES kernel_agent_session(id) ON DELETE CASCADE,
  turn_id INTEGER NOT NULL REFERENCES kernel_agent_turn(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  effect TEXT NOT NULL CHECK(effect IN ('mutate', 'destructive')),
  title TEXT NOT NULL,
  preview_json TEXT NOT NULL CHECK(json_valid(preview_json)),
  input_json TEXT NOT NULL CHECK(json_valid(input_json)),
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'executing', 'executed', 'dismissed', 'expired')),
  result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json)),
  error_message TEXT,
  created_at TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX kernel_agent_proposal_turn ON kernel_agent_proposal(session_id, turn_id);
CREATE INDEX kernel_agent_proposal_user ON kernel_agent_proposal(user_id, status);

-- source 标记由宿主而非模型或用户发起的调用；proposal_id 关联用户确认执行的提案。
ALTER TABLE kernel_audit_log ADD COLUMN proposal_id TEXT;
ALTER TABLE kernel_audit_log ADD COLUMN source TEXT;
