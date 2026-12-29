-- Model-authored text can have no known publication, for example after rewriting a manual note.
ALTER TABLE kernel_board_tile ADD COLUMN model_authored INTEGER NOT NULL DEFAULT 0
  CHECK (model_authored IN (0, 1) AND (kind = 'markdown' OR model_authored = 0));
UPDATE kernel_board_tile SET model_authored = 1 WHERE authored_publication_version IS NOT NULL;
