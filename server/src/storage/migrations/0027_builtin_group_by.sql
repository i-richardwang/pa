-- 运行、会话和待确认操作共享同一套运行合同。
DELETE FROM kernel_agent_proposal;
DELETE FROM kernel_agent_turn_run;
DELETE FROM kernel_agent_turn;
DELETE FROM kernel_agent_session;
DELETE FROM kernel_attribution_run;
DELETE FROM kernel_attribution;
DELETE FROM kernel_run_presentation;
DELETE FROM kernel_run_comparison;
DELETE FROM kernel_run;

-- 两处保存的都是 IR。按配方内声明的名字识别转发，不依赖被调用的外部语义包。
CREATE TEMP TABLE recipes AS
SELECT rowid AS owner, -1 AS position, unit_json AS body FROM kernel_unit
UNION ALL
SELECT a.rowid, u.key, u.value FROM kernel_artifact a, json_each(a.local_units_json) u;

ALTER TABLE recipes ADD COLUMN axis TEXT;
UPDATE recipes SET axis = (
  SELECT p.value ->> 'name' FROM json_each(body, '$.params') p
  WHERE p.value ->> 'type' = 'dimensions'
);

-- 历史认证依据保留当时实际绑定的分组和原始逻辑锁。
UPDATE kernel_certification AS c SET evidence_json = (
  SELECT json_group_array(json(CASE WHEN json_type(e.value, '$.figure.params.' || r.axis) = 'array'
    THEN json_remove(json_set(e.value, '$.figure.group_by',
      json_extract(e.value, '$.figure.params.' || r.axis)), '$.figure.params.' || r.axis)
    ELSE e.value END) ORDER BY e.key)
  FROM json_each(c.evidence_json) e
)
FROM recipes r JOIN kernel_unit u ON u.rowid = r.owner
WHERE r.position = -1 AND r.axis IS NOT NULL AND c.unit_id = u.id AND c.unit_version = u.version;

CREATE TEMP TABLE steps AS
SELECT r.rowid AS recipe, n.key AS position, n.value AS node,
  (SELECT a.key FROM json_each(n.value, '$.args') a
   WHERE a.value ->> 'kind' = 'dimensions'
      OR (a.value ->> 'kind' = 'param' AND a.value ->> 'name' = r.axis)) AS argument
FROM recipes r, json_each(r.body, '$.nodes') n;

UPDATE steps SET node = CASE
  WHEN node ->> 'group_by_param' IS NOT NULL
    THEN json_set(json_remove(node, '$.group_by_param'), '$.with_group_by', json('true'))
  WHEN node ->> 'on_param' IS NOT NULL
    THEN json_set(json_remove(node, '$.on_param'), '$.on_group_by', json('true'))
  WHEN node ->> 'columns_param' IS NOT NULL
    THEN json_set(json_remove(node, '$.columns_param'), '$.pass_group_by', json('true'))
  WHEN argument IS NOT NULL
    THEN json_set(json_remove(node, '$.args.' || argument), '$.group_by',
      coalesce(json_extract(node, '$.args.' || argument || '.columns'), 'group_by'))
  ELSE node END;

-- 同一配方的各项回归检查可以采用不同分组。
CREATE TEMP TABLE checks_by_recipe AS
SELECT r.rowid AS recipe, list.key AS field, item.key AS position,
  CASE WHEN json_type(item.value, '$.params.' || r.axis) = 'array'
    THEN json_remove(json_set(item.value, '$.group_by',
      json_extract(item.value, '$.params.' || r.axis)), '$.params.' || r.axis)
    ELSE item.value END AS item
FROM recipes r, (SELECT 'assertions' AS key UNION ALL SELECT 'invariants') list,
     json_each(r.body, '$.' || list.key) item
WHERE r.axis IS NOT NULL;

UPDATE recipes AS r SET body = json_set(body, '$.assertions',
  json((SELECT json_group_array(json(item) ORDER BY position) FROM checks_by_recipe WHERE recipe = r.rowid AND field = 'assertions')))
WHERE axis IS NOT NULL AND json_type(body, '$.assertions') = 'array';
UPDATE recipes AS r SET body = json_set(body, '$.invariants',
  json((SELECT json_group_array(json(item) ORDER BY position) FROM checks_by_recipe WHERE recipe = r.rowid AND field = 'invariants')))
WHERE axis IS NOT NULL AND json_type(body, '$.invariants') = 'array';
DROP TABLE checks_by_recipe;

CREATE INDEX steps_recipe ON steps(recipe, position);
UPDATE recipes AS r SET body = json_set(body,
  '$.params', json((SELECT json_group_array(json(p.value) ORDER BY p.key) FROM json_each(body, '$.params') p
               WHERE p.value ->> 'type' != 'dimensions')),
  '$.nodes', json((SELECT json_group_array(json(node) ORDER BY position) FROM steps WHERE recipe = r.rowid))
) WHERE EXISTS (SELECT 1 FROM steps WHERE recipe = r.rowid);

UPDATE kernel_unit AS u SET unit_json = r.body
FROM recipes r WHERE r.owner = u.rowid AND r.position = -1;

CREATE INDEX recipes_owner ON recipes(owner, position);
UPDATE kernel_artifact AS a SET local_units_json = (
  SELECT json_group_array(json(body) ORDER BY position) FROM recipes WHERE owner = a.rowid AND position >= 0
) WHERE local_units_json IS NOT NULL;

DROP TABLE steps;
DROP TABLE recipes;
