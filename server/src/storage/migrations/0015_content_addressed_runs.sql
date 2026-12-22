-- kernel_run 行是不可变的聚合结果；同一用户的同一内容键只存一行，历史行没有内容键。
ALTER TABLE kernel_run ADD COLUMN content_key TEXT;
CREATE UNIQUE INDEX kernel_run_content ON kernel_run(user_id, content_key) WHERE content_key IS NOT NULL;

-- 对比卡片是两次运行之上的不可变记录，其 id 与 kernel_run.id 共用卡片句柄空间。
CREATE TABLE kernel_run_comparison (
  id TEXT PRIMARY KEY NOT NULL,
  base_run_id TEXT NOT NULL REFERENCES kernel_run(id) ON DELETE CASCADE,
  reference_run_id TEXT NOT NULL REFERENCES kernel_run(id) ON DELETE CASCADE,
  comparison_json TEXT NOT NULL CHECK(json_valid(comparison_json)),
  content_key TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX kernel_run_comparison_content ON kernel_run_comparison(base_run_id, reference_run_id, content_key) WHERE content_key IS NOT NULL;
CREATE INDEX kernel_run_comparison_base ON kernel_run_comparison(base_run_id);
CREATE INDEX kernel_run_comparison_reference ON kernel_run_comparison(reference_run_id);

-- 对话轮次引用的运行不随 TTL 回收；对比卡片另有一行引用其对照运行。
CREATE TABLE kernel_agent_turn_run (
  turn_id INTEGER NOT NULL REFERENCES kernel_agent_turn(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES kernel_run(id),
  comparison_id TEXT REFERENCES kernel_run_comparison(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX kernel_agent_turn_run_card ON kernel_agent_turn_run(turn_id, coalesce(comparison_id, run_id));
CREATE INDEX kernel_agent_turn_run_run ON kernel_agent_turn_run(run_id);
CREATE INDEX kernel_agent_turn_run_comparison ON kernel_agent_turn_run(comparison_id);

INSERT OR IGNORE INTO kernel_run(id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, created_at, expires_at, viewer_json, governance_json, view_spec_json)
SELECT c.run_id, s.user_id, 'view', json_extract(c.payload_json, '$.trust_badge'), json_extract(c.unit_json, '$.id'), json_extract(c.unit_json, '$.version'), json_extract(c.payload_json, '$.publication_version'), c.unit_json, c.clock_json, c.params_json, c.payload_json, c.created_at, c.created_at, c.viewer_json, c.governance_json, c.view_spec_json
FROM kernel_agent_card c
JOIN kernel_agent_turn t ON t.id = c.turn_id
JOIN kernel_agent_session s ON s.id = t.session_id
ORDER BY c.id;

-- 曾被原地写入对比的运行拆成新的基础运行与沿用原 id 的对比记录，已发出的卡片句柄保持可用。
CREATE TEMP TABLE run_split AS
SELECT r.id AS card_id,
       lower(printf('%s-%s-4%s-%s%s-%s', hex(randomblob(4)), hex(randomblob(2)), substr(hex(randomblob(2)), 2), substr('89ab', 1 + (abs(random()) % 4), 1), substr(hex(randomblob(2)), 2), hex(randomblob(6)))) AS base_id,
       json_extract(r.payload_json, '$.comparison.reference_run_id') AS reference_id
FROM kernel_run r
WHERE json_type(r.payload_json, '$.comparison') = 'object'
  AND EXISTS (
    SELECT 1 FROM kernel_run x
    WHERE x.id = json_extract(r.payload_json, '$.comparison.reference_run_id') AND x.user_id = r.user_id AND x.id <> r.id
  );

INSERT INTO kernel_run(id, user_id, mode, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, created_at, expires_at, viewer_json, governance_json, view_spec_json)
SELECT s.base_id, r.user_id, r.mode, r.trust_badge, r.unit_id, r.unit_version, r.publication_version, r.unit_json, r.clock_json, r.params_json, json_set(json_remove(r.payload_json, '$.comparison'), '$.run_id', s.base_id), r.created_at, r.expires_at, r.viewer_json, r.governance_json, r.view_spec_json
FROM run_split s JOIN kernel_run r ON r.id = s.card_id;

INSERT INTO kernel_run_comparison(id, base_run_id, reference_run_id, comparison_json, created_at)
SELECT s.card_id, s.base_id, coalesce(x.base_id, s.reference_id), json_set(json_extract(r.payload_json, '$.comparison'), '$.reference_run_id', coalesce(x.base_id, s.reference_id)), r.created_at
FROM run_split s
JOIN kernel_run r ON r.id = s.card_id
LEFT JOIN run_split x ON x.card_id = s.reference_id;

INSERT OR IGNORE INTO kernel_agent_turn_run(turn_id, run_id, comparison_id)
SELECT c.turn_id, r.id, s.card_id
FROM kernel_agent_card c
JOIN kernel_agent_turn t ON t.id = c.turn_id
JOIN kernel_agent_session o ON o.id = t.session_id
LEFT JOIN run_split s ON s.card_id = c.run_id
JOIN kernel_run r ON r.id = coalesce(s.base_id, c.run_id) AND r.user_id = o.user_id
ORDER BY c.turn_id, c.position;

INSERT OR IGNORE INTO kernel_agent_turn_run(turn_id, run_id, comparison_id)
SELECT t.turn_id, c.reference_run_id, NULL
FROM kernel_agent_turn_run t
JOIN kernel_run_comparison c ON c.id = t.comparison_id;

DELETE FROM kernel_run WHERE id IN (SELECT card_id FROM run_split);
UPDATE kernel_run SET payload_json = json_remove(payload_json, '$.comparison') WHERE json_type(payload_json, '$.comparison') IS NOT NULL;
DROP TABLE run_split;
DROP TABLE kernel_agent_card;

ALTER TABLE kernel_audit_log ADD COLUMN channel TEXT CHECK(channel IS NULL OR channel IN ('mcp', 'agent', 'web'));
ALTER TABLE kernel_audit_log ADD COLUMN target_id TEXT;
