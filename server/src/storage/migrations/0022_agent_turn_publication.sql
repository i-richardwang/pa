-- 回答开始时的数据版本；更早的轮次没有记录，保持为空。
ALTER TABLE kernel_agent_turn ADD COLUMN publication_version TEXT;
