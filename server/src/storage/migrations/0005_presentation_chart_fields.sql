CREATE TEMP TABLE presentation_updates (
  original TEXT PRIMARY KEY,
  normalized TEXT NOT NULL
) WITHOUT ROWID;

INSERT INTO presentation_updates
WITH documents(view) AS (
  SELECT presentation_json FROM report
  UNION SELECT presentation_json FROM report_revision
  UNION SELECT metadata_json -> '$.presentation' FROM query_run
), stripped(view, normalized) AS (
  SELECT view, CASE view ->> '$.type'
    WHEN 'table' THEN json_remove(view, '$.x', '$.y', '$.y2', '$.groupBy', '$.orientation',
      '$.stack', '$.preferences.series', '$.preferences.value_labels')
    WHEN 'kpi' THEN json_remove(view, '$.x', '$.y2', '$.groupBy', '$.orientation', '$.stack',
      '$.columns', '$.preferences')
    -- 多指标饼图在运行时回退为表格，按表格保存。
    WHEN 'pie' THEN CASE WHEN json_array_length(view, '$.y') > 1 THEN json('{"type":"table"}')
      ELSE json_remove(view, '$.y2', '$.groupBy', '$.orientation', '$.stack', '$.columns',
        '$.preferences') END
    WHEN 'line' THEN json_remove(view, '$.x', '$.orientation', '$.stack', '$.columns',
      '$.preferences.table_shading')
    WHEN 'bar' THEN json_remove(view, '$.columns', '$.preferences.table_shading')
  END
  FROM documents
)
SELECT view, normalized FROM stripped WHERE normalized <> json(view);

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
