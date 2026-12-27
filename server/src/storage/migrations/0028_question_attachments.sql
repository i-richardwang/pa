-- 仅记录提问时已核准并随问题发送的对象名称。旧消息没有可核验的记录。
ALTER TABLE kernel_agent_turn ADD COLUMN attachments_json TEXT
  CHECK(attachments_json IS NULL OR (role = 'user' AND json_valid(attachments_json) AND json_type(attachments_json) = 'array'));
