-- 对话按模型实际收发的消息保存：提问行存用户提问，回答行存首轮宿主预读与逐步的工具调用、结果与结论；为空的行以 content 作为一条普通消息。
ALTER TABLE kernel_agent_turn ADD COLUMN messages_json TEXT CHECK(messages_json IS NULL OR json_valid(messages_json));
-- 截至该轮结束的上下文 token 数，决定下一轮何时折叠较早的查询结果。
ALTER TABLE kernel_agent_turn ADD COLUMN context_tokens INTEGER CHECK(context_tokens IS NULL OR context_tokens >= 0);
-- 回答开始时的数据版本；更早的轮次没有记录，保持为空。
ALTER TABLE kernel_agent_turn ADD COLUMN publication_version TEXT;

-- 追问只存于 brief_json，并入正文后该列可删除。
UPDATE kernel_agent_turn
SET content = trim(content || char(10) || char(10) || (
  SELECT json_extract(b.value, '$.question') FROM json_each(kernel_agent_turn.brief_json) b
  WHERE json_extract(b.value, '$.kind') = 'clarification' LIMIT 1
), char(10))
WHERE EXISTS (
  SELECT 1 FROM json_each(kernel_agent_turn.brief_json) b
  WHERE json_extract(b.value, '$.kind') = 'clarification'
);
ALTER TABLE kernel_agent_turn DROP COLUMN brief_json;
ALTER TABLE kernel_agent_turn DROP COLUMN context_turn_ids_json;

-- 过程只含旁白与工具，步骤不带证据编号。
UPDATE kernel_agent_turn
SET trace_json = (
  SELECT json_group_array(json_remove(s.value, '$.evidence_id')) FROM json_each(kernel_agent_turn.trace_json) s
  WHERE json_extract(s.value, '$.kind') <> 'reasoning'
)
WHERE trace_json IS NOT NULL;

-- 卡片以 run_id 指代；presented 表示该轮向用户展示了它。
DROP INDEX kernel_agent_turn_run_handle;
ALTER TABLE kernel_agent_turn_run DROP COLUMN handle;
