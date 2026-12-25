CREATE TABLE kernel_run_presentation (
  id TEXT PRIMARY KEY NOT NULL,
  base_run_id TEXT NOT NULL REFERENCES kernel_run(id) ON DELETE CASCADE,
  comparison_id TEXT REFERENCES kernel_run_comparison(id) ON DELETE CASCADE,
  presentation_json TEXT NOT NULL CHECK(json_valid(presentation_json)),
  content_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX kernel_run_presentation_content
  ON kernel_run_presentation(base_run_id, coalesce(comparison_id, ''), content_key);
CREATE INDEX kernel_run_presentation_base ON kernel_run_presentation(base_run_id);
CREATE INDEX kernel_run_presentation_comparison ON kernel_run_presentation(comparison_id);

ALTER TABLE kernel_agent_turn_run
  ADD COLUMN presentation_id TEXT REFERENCES kernel_run_presentation(id) ON DELETE CASCADE;
DROP INDEX kernel_agent_turn_run_card;
CREATE UNIQUE INDEX kernel_agent_turn_run_card
  ON kernel_agent_turn_run(turn_id, coalesce(attribution_id, presentation_id, comparison_id, run_id));
CREATE INDEX kernel_agent_turn_run_presentation ON kernel_agent_turn_run(presentation_id);
