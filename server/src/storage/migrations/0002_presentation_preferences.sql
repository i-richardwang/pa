CREATE TEMP TABLE presentation_updates (
  original TEXT PRIMARY KEY,
  normalized TEXT NOT NULL
) WITHOUT ROWID;

INSERT INTO presentation_updates
WITH documents(view) AS (
  SELECT presentation_json FROM report
  UNION SELECT presentation_json FROM report_revision
  UNION SELECT metadata_json -> '$.presentation' FROM query_run
), preferences AS (
  SELECT view, view ->> '$.type' AS chart, view -> '$.preferences' AS prefs
  FROM documents
  WHERE json_type(view, '$.preferences') = 'object'
)
SELECT view, json_patch(view, json_object(
  'columns', CASE
    WHEN chart = 'table' AND prefs ->> '$.column_axis' = 'rows' THEN json_array('time')
    WHEN chart = 'table' AND prefs ->> '$.column_axis' = 'columns' THEN json_array('time', 'metrics')
    ELSE view -> '$.columns'
  END,
  'preferences', json_object(
    'series', CASE WHEN chart IN ('line', 'bar') THEN prefs -> '$.series' END,
    'value_labels', CASE WHEN chart IN ('line', 'bar') AND prefs ->> '$.show_labels' THEN 'all' END,
    'table_shading', CASE WHEN chart = 'table' AND json_type(prefs, '$.table_shading') = 'text'
      THEN json_object('palette', prefs ->> '$.table_shading') END,
    'column_axis', NULL,
    'show_labels', NULL
  )
))
FROM preferences
WHERE (json_type(prefs, '$.column_axis') IS NOT NULL OR
       json_type(prefs, '$.show_labels') IS NOT NULL OR
       json_type(prefs, '$.table_shading') = 'text')
  AND NOT EXISTS (SELECT 1 FROM json_each(prefs)
                  WHERE key NOT IN ('column_axis', 'show_labels', 'table_shading', 'series'));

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
