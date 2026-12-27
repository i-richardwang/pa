ALTER TABLE kernel_board
  ADD COLUMN layout_mode TEXT NOT NULL DEFAULT 'grid' CHECK (layout_mode IN ('grid', 'document'));

UPDATE kernel_board SET layout_mode = 'document' WHERE preset = 'report';

-- Capture the reading order once. Grid coordinates remain intact when editing a document.
WITH ordered AS MATERIALIZED (
  SELECT t.id,
         row_number() OVER (
           PARTITION BY t.board_id
           ORDER BY json_extract(t.layout_json, '$.y'), json_extract(t.layout_json, '$.x'), t.position, t.id
         ) - 1 AS position
    FROM kernel_board_tile AS t
    JOIN kernel_board AS b ON b.id = t.board_id
   WHERE b.layout_mode = 'document'
)
UPDATE kernel_board_tile AS t
   SET position = ordered.position
  FROM ordered
 WHERE ordered.id = t.id;
