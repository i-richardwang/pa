CREATE TEMP TABLE query_updates (
  original TEXT PRIMARY KEY,
  normalized TEXT NOT NULL
) WITHOUT ROWID;

-- json_patch 丢弃值为 null 的成员，原查询未设置的 limit 与排名层级保持缺省。
INSERT INTO query_updates
WITH documents(query) AS (
  SELECT query_ir_json FROM query_run
  UNION SELECT query_ir_json FROM report
  UNION SELECT query_ir_json FROM report_revision
), sorts(query, sort, top_count) AS (
  SELECT query, query -> '$.sort', query ->> '$.sort.limit'
  FROM documents
  WHERE json_type(query, '$.sort.by') = 'text'
)
SELECT query, json_set(query, '$.sort', json_patch('{}', CASE sort ->> '$.by'
  WHEN 'dimension' THEN json_object(
    'kind', 'dimension',
    'dimension', sort ->> '$.dimension',
    'direction', sort ->> '$.direction',
    'limit', CASE WHEN top_count IS NOT NULL THEN json_object('count', top_count) END)
  ELSE json_object(
    'kind', 'column',
    'column', sort ->> '$.by',
    'direction', sort ->> '$.direction',
    'limit', CASE WHEN top_count IS NOT NULL
      THEN json_object('count', top_count, 'level', sort ->> '$.dimension') END)
END))
FROM sorts;

UPDATE query_run
SET query_ir_json = normalized
FROM query_updates WHERE query_ir_json = original;

UPDATE report
SET query_ir_json = normalized
FROM query_updates WHERE query_ir_json = original;

UPDATE report_revision
SET query_ir_json = normalized
FROM query_updates WHERE query_ir_json = original;

DROP TABLE query_updates;

CREATE TEMP TABLE presentation_updates (
  original TEXT PRIMARY KEY,
  normalized TEXT NOT NULL
) WITHOUT ROWID;

-- 标量子查询的结果不带 JSON 子类型，外层 json() 使 json_set 写入数组而非字符串。
INSERT INTO presentation_updates
WITH documents(view) AS (
  SELECT presentation_json FROM report
  UNION SELECT presentation_json FROM report_revision
  UNION SELECT metadata_json -> '$.presentation' FROM query_run
)
SELECT view, json_set(view, '$.columns', json((
  SELECT json_group_array(json(CASE value
    WHEN 'metrics' THEN json_object('kind', 'metrics')
    WHEN 'time' THEN json_object('kind', 'time')
    ELSE json_object('kind', 'dimension', 'dimension', value)
  END) ORDER BY key)
  FROM json_each(view, '$.columns')
)))
FROM documents
WHERE view ->> '$.type' = 'table'
  AND json_array_length(view, '$.columns') > 0
  AND NOT EXISTS (SELECT 1 FROM json_each(view, '$.columns') WHERE type <> 'text');

UPDATE report
SET presentation_json = normalized
FROM presentation_updates WHERE presentation_json = original;

UPDATE report_revision
SET presentation_json = normalized
FROM presentation_updates WHERE presentation_json = original;

UPDATE query_run
SET metadata_json = json_set(metadata_json, '$.presentation', json(normalized))
FROM presentation_updates WHERE metadata_json -> '$.presentation' = original;

DROP TABLE presentation_updates;
