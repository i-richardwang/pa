ALTER TABLE kernel_agent_session ADD COLUMN viewer_json TEXT CHECK(viewer_json IS NULL OR json_valid(viewer_json));
ALTER TABLE kernel_agent_turn ADD COLUMN viewer_json TEXT CHECK(viewer_json IS NULL OR json_valid(viewer_json));
ALTER TABLE kernel_agent_turn ADD COLUMN context_turn_id INTEGER CHECK(context_turn_id IS NULL OR context_turn_id >= 0);
