-- 归因是对一张卡片（单次运行或对比）的不可变拆解，句柄带 attr_ 前缀，不与卡片句柄混用。
CREATE TABLE kernel_attribution (
  id TEXT PRIMARY KEY NOT NULL CHECK(substr(id, 1, 5) = 'attr_'),
  user_id TEXT NOT NULL,
  base_run_id TEXT NOT NULL REFERENCES kernel_run(id) ON DELETE CASCADE,
  comparison_id TEXT REFERENCES kernel_run_comparison(id) ON DELETE CASCADE,
  measure_key TEXT NOT NULL,
  attribution_json TEXT NOT NULL CHECK(json_valid(attribution_json)),
  content_key TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX kernel_attribution_content ON kernel_attribution(user_id, content_key);
CREATE INDEX kernel_attribution_base ON kernel_attribution(base_run_id);
CREATE INDEX kernel_attribution_comparison ON kernel_attribution(comparison_id);

-- 归因读过的每次运行都在读取时重新核对权限；dimension 为空的行是整份归因共同依赖的运行，其余只关系到各自维度。
CREATE TABLE kernel_attribution_run (
  attribution_id TEXT NOT NULL REFERENCES kernel_attribution(id) ON DELETE CASCADE,
  dimension TEXT,
  run_id TEXT NOT NULL REFERENCES kernel_run(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX kernel_attribution_run_member ON kernel_attribution_run(attribution_id, coalesce(dimension, ''), run_id);
CREATE INDEX kernel_attribution_run_run ON kernel_attribution_run(run_id);

-- 对话轮次引用归因时，run_id 与 comparison_id 指向被拆解的卡片，归因再保留它读过的运行。
ALTER TABLE kernel_agent_turn_run ADD COLUMN attribution_id TEXT REFERENCES kernel_attribution(id) ON DELETE CASCADE;
DROP INDEX kernel_agent_turn_run_card;
CREATE UNIQUE INDEX kernel_agent_turn_run_card ON kernel_agent_turn_run(turn_id, coalesce(attribution_id, comparison_id, run_id));
CREATE INDEX kernel_agent_turn_run_attribution ON kernel_agent_turn_run(attribution_id);
