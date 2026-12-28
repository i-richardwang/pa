-- A turn may ask to open one figure of a shared aggregate card. Only the locator survives.
ALTER TABLE kernel_agent_turn_run ADD COLUMN record_cell_json TEXT
  CHECK (record_cell_json IS NULL OR (
    presented = 1 AND attribution_id IS NULL AND json_valid(record_cell_json)
  ));
