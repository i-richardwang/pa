-- 组织范围只按部门编号书写：授权里的路径写法 /a/b/c/ 归一为叶子编号 c，无法归一的条目丢弃。
CREATE TEMP TABLE grant_rewrite AS
SELECT a.user_id,
       json_set(a.org_scope_json, '$.department_ids', json((
         SELECT json_group_array(id) FROM (
           SELECT DISTINCT CASE
                    WHEN instr(d.value, '/') = 0 THEN trim(d.value)
                    ELSE substr(rtrim(d.value, '/'), length(rtrim(rtrim(d.value, '/'), replace(d.value, '/', ''))) + 1)
                  END AS id
           FROM json_each(a.org_scope_json, '$.department_ids') d
           WHERE d.type = 'text'
             AND (instr(d.value, '/') = 0 OR (d.value LIKE '/%/' AND instr(d.value, '//') = 0))
           ORDER BY 1
         ) WHERE id <> ''
       ))) AS org_scope_json
FROM user_authorization a
WHERE json_type(a.org_scope_json, '$.department_ids') = 'array'
  AND EXISTS (
    SELECT 1 FROM json_each(a.org_scope_json, '$.department_ids') d
    WHERE d.type <> 'text' OR instr(d.value, '/') > 0
  );

UPDATE user_authorization
SET org_scope_json = (SELECT g.org_scope_json FROM grant_rewrite g WHERE g.user_id = user_authorization.user_id)
WHERE user_id IN (SELECT user_id FROM grant_rewrite);

-- 审计条目自带请求：运行过期后仍能读出当时问了什么。
ALTER TABLE kernel_audit_log ADD COLUMN request_json TEXT CHECK(request_json IS NULL OR json_valid(request_json));

INSERT INTO kernel_audit_log(user_id, action, row_count, outcome, created_at)
SELECT 'system', 'migration_0016_org_grants', count(*), 'ok', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM grant_rewrite HAVING count(*) > 0;
DROP TABLE grant_rewrite;

-- 无法证明执行范围的运行：缺查看者、治理或视图快照，查看者按部门路径授权，治理缺抑制契约或逻辑摘要。
CREATE TEMP TABLE dead_run AS
SELECT r.id FROM kernel_run r
WHERE r.viewer_json IS NULL OR r.governance_json IS NULL OR r.view_spec_json IS NULL
   OR json_type(r.viewer_json, '$.org_clauses') IS NOT 'array'
   OR EXISTS (SELECT 1 FROM json_each(r.viewer_json, '$.org_clauses') c WHERE json_array_length(c.value, '$.dept_paths') > 0)
   OR json_type(r.governance_json, '$.suppression') IS NOT 'object'
   OR json_type(r.governance_json, '$.logic_digest') IS NOT 'text'
   OR EXISTS (
     SELECT 1 FROM json_each(r.governance_json, '$.org_filter.department_ids') d
     WHERE instr(d.value, '/') > 0
   )
   OR EXISTS (
     SELECT 1 FROM json_each(r.governance_json, '$.org_filters') f, json_each(f.value, '$.department_ids') d
     WHERE instr(d.value, '/') > 0
   );

CREATE TEMP TABLE dead_comparison AS
SELECT c.id FROM kernel_run_comparison c
WHERE c.base_run_id IN (SELECT id FROM dead_run) OR c.reference_run_id IN (SELECT id FROM dead_run);

-- 引用过这些运行的会话整段删除：只删运行会让对话里据其得出的文字留下来。
-- 缺查看者快照的会话、缺上下文依赖的轮次同样无法证明来源。
CREATE TEMP TABLE dead_session AS
SELECT s.id FROM kernel_agent_session s
WHERE s.viewer_json IS NULL
   OR json_type(s.viewer_json, '$.org_clauses') IS NOT 'array'
   OR EXISTS (SELECT 1 FROM json_each(s.viewer_json, '$.org_clauses') c WHERE json_array_length(c.value, '$.dept_paths') > 0)
   OR EXISTS (
     SELECT 1 FROM kernel_agent_turn t
     WHERE t.session_id = s.id AND (
       t.context_turn_ids_json IS NULL
       OR (t.viewer_json IS NOT NULL AND json_type(t.viewer_json, '$.org_clauses') IS NOT 'array')
       OR EXISTS (SELECT 1 FROM json_each(t.viewer_json, '$.org_clauses') c WHERE json_array_length(c.value, '$.dept_paths') > 0)
       OR EXISTS (
         SELECT 1 FROM kernel_agent_turn_run x
         WHERE x.turn_id = t.id
           AND (x.run_id IN (SELECT id FROM dead_run) OR x.comparison_id IN (SELECT id FROM dead_comparison))
       )
       OR EXISTS (
         SELECT 1 FROM json_each(t.run_ids_json) j
         WHERE CASE j.type WHEN 'object' THEN json_extract(j.value, '$.hidden') ELSE j.value END
               IN (SELECT id FROM dead_run UNION ALL SELECT id FROM dead_comparison)
       )
     )
   );

DELETE FROM kernel_agent_turn_run
WHERE turn_id IN (SELECT id FROM kernel_agent_turn WHERE session_id IN (SELECT id FROM dead_session));
DELETE FROM kernel_agent_turn WHERE session_id IN (SELECT id FROM dead_session);
DELETE FROM kernel_agent_session WHERE id IN (SELECT id FROM dead_session);
DELETE FROM kernel_run_comparison WHERE id IN (SELECT id FROM dead_comparison);
DELETE FROM kernel_run WHERE id IN (SELECT id FROM dead_run);
DROP TABLE dead_session;
DROP TABLE dead_comparison;
DROP TABLE dead_run;

-- 留下的运行改写为当前格式：组织收窄并入视图，载荷不再另记组织范围，查看者不再带部门路径。
UPDATE kernel_run
SET view_spec_json = json_remove(view_spec_json, '$.assertions', '$.invariants');

UPDATE kernel_run
SET view_spec_json = json_set(view_spec_json, '$.org_scope', json((
  SELECT json_group_array(json(f.scope)) FROM (
    SELECT 0 AS layer, 0 AS position, json_extract(kernel_run.governance_json, '$.org_filter') AS scope
    UNION ALL
    SELECT 1, e.key, e.value FROM json_each(kernel_run.governance_json, '$.org_filters') e
    ORDER BY 1, 2
  ) f WHERE json_extract(f.scope, '$.kind') = 'scoped'
)))
WHERE json_extract(governance_json, '$.org_filter.kind') = 'scoped'
   OR EXISTS (
     SELECT 1 FROM json_each(kernel_run.governance_json, '$.org_filters') e
     WHERE json_extract(e.value, '$.kind') = 'scoped'
   );

UPDATE kernel_run
SET governance_json = json_remove(governance_json, '$.org_filter', '$.org_filters'),
    payload_json = json_set(json_remove(payload_json, '$.org_scope'), '$.view_spec', json(view_spec_json)),
    viewer_json = json_set(viewer_json, '$.org_clauses', json((
      SELECT json_group_array(json_remove(c.value, '$.dept_paths'))
      FROM json_each(kernel_run.viewer_json, '$.org_clauses') c
    )));

UPDATE kernel_agent_session
SET viewer_json = json_set(viewer_json, '$.org_clauses', json((
  SELECT json_group_array(json_remove(c.value, '$.dept_paths'))
  FROM json_each(kernel_agent_session.viewer_json, '$.org_clauses') c
)));

UPDATE kernel_agent_turn
SET viewer_json = json_set(viewer_json, '$.org_clauses', json((
  SELECT json_group_array(json_remove(c.value, '$.dept_paths'))
  FROM json_each(kernel_agent_turn.viewer_json, '$.org_clauses') c
)))
WHERE viewer_json IS NOT NULL;

-- 没有视图或逻辑摘要的已存视图无法回放；其余逻辑锁归一为 { mode, metrics, params, logic_digest }。
CREATE TEMP TABLE dead_artifact AS
SELECT a.id FROM kernel_artifact a
WHERE a.view_spec_json IS NULL
   OR json_type(a.view_spec_json, '$.metrics') IS NOT 'array'
   OR json_type(a.logic_pin_json, '$.logic_digest') IS NOT 'text'
   OR json_extract(a.logic_pin_json, '$.mode') NOT IN ('follow', 'pinned')
   OR json_extract(a.logic_pin_json, '$.mode') IS NULL
   OR (
     coalesce(json_array_length(a.logic_pin_json, '$.metrics'), 0) = 0
     AND (
       json_extract(a.logic_pin_json, '$.unit_status') IS NULL
       OR json_extract(a.logic_pin_json, '$.unit_status') NOT IN ('certified', 'derived', 'draft')
       OR EXISTS (
         SELECT 1 FROM json_each(a.view_spec_json, '$.metrics') m
         WHERE coalesce(json_extract(m.value, '$.version'), json_extract(a.logic_pin_json, '$.unit_version')) IS NULL
       )
     )
   );

DELETE FROM kernel_board_tile WHERE artifact_id IN (SELECT id FROM dead_artifact);
DELETE FROM kernel_artifact WHERE id IN (SELECT id FROM dead_artifact);
DROP TABLE dead_artifact;

UPDATE kernel_artifact
SET view_spec_json = json_remove(view_spec_json, '$.assertions', '$.invariants'),
    logic_pin_json = json_object(
      'mode', json_extract(logic_pin_json, '$.mode'),
      'metrics', json(CASE
        WHEN coalesce(json_array_length(logic_pin_json, '$.metrics'), 0) > 0 THEN json_extract(logic_pin_json, '$.metrics')
        ELSE (
          SELECT json_group_array(json_object(
            'unit_id', json_extract(m.value, '$.unit_id'),
            'version', coalesce(json_extract(m.value, '$.version'), json_extract(kernel_artifact.logic_pin_json, '$.unit_version')),
            'status', json_extract(kernel_artifact.logic_pin_json, '$.unit_status')
          ))
          FROM json_each(kernel_artifact.view_spec_json, '$.metrics') m
        )
      END),
      'params', json(coalesce(json_extract(logic_pin_json, '$.params'), '{}')),
      'logic_digest', json_extract(logic_pin_json, '$.logic_digest')
    );

-- 以下按新约束重建表。父表在外键开启时被删除会连带清空子表，故子表先移入临时表再原样建回。
CREATE TEMP TABLE staged_turn_run AS SELECT * FROM kernel_agent_turn_run;
CREATE TEMP TABLE staged_comparison AS SELECT * FROM kernel_run_comparison;
CREATE TEMP TABLE staged_turn AS SELECT * FROM kernel_agent_turn;
CREATE TEMP TABLE staged_tile AS SELECT * FROM kernel_board_tile;
DROP TABLE kernel_agent_turn_run;
DROP TABLE kernel_run_comparison;
DROP TABLE kernel_agent_turn;
DROP TABLE kernel_board_tile;

-- kernel_run：查看者、治理与视图快照必填；format_version 记载载荷格式，旧内容键不属于新的键空间。
CREATE TABLE kernel_run_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  format_version INTEGER NOT NULL DEFAULT 3,
  trust_badge TEXT NOT NULL CHECK(trust_badge IN ('certified','derived','draft')),
  unit_id TEXT NOT NULL,
  unit_version TEXT NOT NULL,
  publication_version TEXT NOT NULL,
  unit_json TEXT NOT NULL CHECK(json_valid(unit_json)),
  clock_json TEXT NOT NULL CHECK(json_valid(clock_json)),
  params_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(params_json)),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  viewer_json TEXT NOT NULL CHECK(json_valid(viewer_json)),
  governance_json TEXT NOT NULL CHECK(json_valid(governance_json)),
  view_spec_json TEXT NOT NULL CHECK(json_valid(view_spec_json)),
  content_key TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL
);
INSERT INTO kernel_run_next(id, user_id, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, viewer_json, governance_json, view_spec_json, created_at, expires_at)
SELECT id, user_id, trust_badge, unit_id, unit_version, publication_version, unit_json, clock_json, params_json, payload_json, viewer_json, governance_json, view_spec_json, created_at, expires_at
FROM kernel_run;
DROP TABLE kernel_run;
ALTER TABLE kernel_run_next RENAME TO kernel_run;
CREATE UNIQUE INDEX kernel_run_content ON kernel_run(user_id, content_key) WHERE content_key IS NOT NULL;
CREATE INDEX kernel_run_user ON kernel_run(user_id, created_at DESC);
CREATE INDEX kernel_run_expiry ON kernel_run(expires_at);

CREATE TABLE kernel_run_comparison (
  id TEXT PRIMARY KEY NOT NULL,
  base_run_id TEXT NOT NULL REFERENCES kernel_run(id) ON DELETE CASCADE,
  reference_run_id TEXT NOT NULL REFERENCES kernel_run(id) ON DELETE CASCADE,
  comparison_json TEXT NOT NULL CHECK(json_valid(comparison_json)),
  content_key TEXT,
  created_at TEXT NOT NULL
);
INSERT INTO kernel_run_comparison(id, base_run_id, reference_run_id, comparison_json, content_key, created_at)
SELECT id, base_run_id, reference_run_id, comparison_json, content_key, created_at FROM staged_comparison;
CREATE UNIQUE INDEX kernel_run_comparison_content ON kernel_run_comparison(base_run_id, reference_run_id, content_key) WHERE content_key IS NOT NULL;
CREATE INDEX kernel_run_comparison_base ON kernel_run_comparison(base_run_id);
CREATE INDEX kernel_run_comparison_reference ON kernel_run_comparison(reference_run_id);

-- kernel_agent_session / kernel_agent_turn：会话必有查看者快照，轮次必有上下文依赖。
CREATE TABLE kernel_agent_session_next (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  viewer_json TEXT NOT NULL CHECK(json_valid(viewer_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO kernel_agent_session_next(id, user_id, title, viewer_json, created_at, updated_at)
SELECT id, user_id, title, viewer_json, created_at, updated_at FROM kernel_agent_session;
DROP TABLE kernel_agent_session;
ALTER TABLE kernel_agent_session_next RENAME TO kernel_agent_session;
CREATE INDEX kernel_agent_session_user ON kernel_agent_session(user_id, updated_at DESC);

CREATE TABLE kernel_agent_turn (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES kernel_agent_session(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  run_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(run_ids_json)),
  viewer_json TEXT CHECK(viewer_json IS NULL OR json_valid(viewer_json)),
  context_turn_ids_json TEXT NOT NULL CHECK(json_valid(context_turn_ids_json) AND json_type(context_turn_ids_json) = 'array'),
  tool_summary TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO kernel_agent_turn(id, session_id, role, content, run_ids_json, viewer_json, context_turn_ids_json, tool_summary, created_at)
SELECT id, session_id, role, content, run_ids_json, viewer_json, context_turn_ids_json, tool_summary, created_at FROM staged_turn;
CREATE INDEX kernel_agent_turn_session ON kernel_agent_turn(session_id, id);

CREATE TABLE kernel_agent_turn_run (
  turn_id INTEGER NOT NULL REFERENCES kernel_agent_turn(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES kernel_run(id),
  comparison_id TEXT REFERENCES kernel_run_comparison(id) ON DELETE CASCADE
);
INSERT INTO kernel_agent_turn_run(turn_id, run_id, comparison_id)
SELECT turn_id, run_id, comparison_id FROM staged_turn_run;
CREATE UNIQUE INDEX kernel_agent_turn_run_card ON kernel_agent_turn_run(turn_id, coalesce(comparison_id, run_id));
CREATE INDEX kernel_agent_turn_run_run ON kernel_agent_turn_run(run_id);
CREATE INDEX kernel_agent_turn_run_comparison ON kernel_agent_turn_run(comparison_id);

-- kernel_artifact：视图必填。
CREATE TABLE kernel_artifact_next (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','shared')),
  view_spec_json TEXT NOT NULL CHECK(json_valid(view_spec_json)),
  logic_pin_json TEXT NOT NULL CHECK(json_valid(logic_pin_json)),
  vintage_pin_json TEXT NOT NULL CHECK(json_valid(vintage_pin_json)),
  clock_pin_json TEXT NOT NULL CHECK(json_valid(clock_pin_json)),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO kernel_artifact_next(id, owner_id, title, description, visibility, view_spec_json, logic_pin_json, vintage_pin_json, clock_pin_json, archived_at, created_at, updated_at)
SELECT id, owner_id, title, description, visibility, view_spec_json, logic_pin_json, vintage_pin_json, clock_pin_json, archived_at, created_at, updated_at FROM kernel_artifact;
DROP TABLE kernel_artifact;
ALTER TABLE kernel_artifact_next RENAME TO kernel_artifact;
CREATE INDEX kernel_artifact_owner ON kernel_artifact(owner_id, archived_at, updated_at DESC);
CREATE INDEX kernel_artifact_visibility ON kernel_artifact(visibility, archived_at, updated_at DESC);

CREATE TABLE kernel_board_tile (
  id TEXT PRIMARY KEY NOT NULL,
  board_id TEXT NOT NULL REFERENCES kernel_board(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('artifact', 'markdown')),
  artifact_id TEXT REFERENCES kernel_artifact(id),
  markdown_text TEXT,
  layout_json TEXT NOT NULL CHECK(json_valid(layout_json)),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (kind = 'artifact' AND artifact_id IS NOT NULL AND markdown_text IS NULL) OR
    (kind = 'markdown' AND markdown_text IS NOT NULL AND artifact_id IS NULL)
  )
);
INSERT INTO kernel_board_tile(id, board_id, kind, artifact_id, markdown_text, layout_json, position, created_at)
SELECT id, board_id, kind, artifact_id, markdown_text, layout_json, position, created_at FROM staged_tile;
CREATE INDEX kernel_board_tile_artifact ON kernel_board_tile(artifact_id);
CREATE INDEX kernel_board_tile_board ON kernel_board_tile(board_id, position);

DROP TABLE staged_turn_run;
DROP TABLE staged_comparison;
DROP TABLE staged_turn;
DROP TABLE staged_tile;
