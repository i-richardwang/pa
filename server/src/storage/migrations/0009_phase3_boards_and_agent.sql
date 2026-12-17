CREATE TABLE kernel_board (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  preset TEXT NOT NULL DEFAULT 'dashboard' CHECK(preset IN ('dashboard', 'report')),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('private', 'shared')),
  archived_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX kernel_board_owner ON kernel_board(owner_id, archived_at, updated_at DESC);

CREATE TABLE kernel_board_tile (
  id TEXT PRIMARY KEY NOT NULL,
  board_id TEXT NOT NULL REFERENCES kernel_board(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('artifact', 'markdown')),
  artifact_id TEXT REFERENCES kernel_artifact(id),
  markdown_text TEXT,
  layout_json TEXT NOT NULL CHECK(json_valid(layout_json)),
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (
    (kind = 'artifact' AND artifact_id IS NOT NULL AND markdown_text IS NULL) OR
    (kind = 'markdown' AND markdown_text IS NOT NULL AND artifact_id IS NULL)
  )
);
CREATE INDEX kernel_board_tile_board ON kernel_board_tile(board_id, position);

-- 内置 Web Agent 会话只存用户问题、助手文本与 run_id 引用，逐人实名记录不得落库。
CREATE TABLE kernel_agent_session (
  id TEXT PRIMARY KEY NOT NULL,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX kernel_agent_session_user ON kernel_agent_session(user_id, updated_at DESC);

CREATE TABLE kernel_agent_turn (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES kernel_agent_session(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  run_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(run_ids_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX kernel_agent_turn_session ON kernel_agent_turn(session_id, id);
