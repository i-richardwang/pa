ALTER TABLE kernel_agent_turn ADD COLUMN context_turn_ids_json TEXT CHECK(context_turn_ids_json IS NULL OR (json_valid(context_turn_ids_json) AND json_type(context_turn_ids_json) = 'array'));
