import { randomUUID } from "node:crypto";
import type { AgentSessionRecord, AgentTurnRecord } from "@pa/kernel/protocol";
import type { SqliteDatabase } from "../storage/sqlite.ts";

type Row = Record<string, unknown>;

export interface StoredAgentSession extends AgentSessionRecord {
  viewer_json: string | null;
}

// Silent and reference runs must pass live revalidation without reopening a card.
type RunReference = string | { hidden: string };
function decodeReferences(json: string) {
  const refs = JSON.parse(json) as RunReference[];
  return {
    run_ids: refs.map((r) => (typeof r === "string" ? r : r.hidden)),
    card_ids: refs.filter((r) => typeof r === "string"),
  };
}
export interface StoredAgentTurn extends AgentTurnRecord {
  card_ids: string[];
  viewer_json: string | null;
  /** Legacy 0010 clean-prefix marker (`0` = empty history) for rows written before 0011. */
  context_turn_id: number | null;
  /** Exact turn ids included in the prompt that produced this turn (`null` for pre-0011 rows). */
  context_turn_ids: number[] | null;
}

const toSession = (row: Row): AgentSessionRecord => ({
  id: String(row.id),
  title: String(row.title),
  created_at: String(row.created_at),
  updated_at: String(row.updated_at),
});

const toStoredSession = (row: Row): StoredAgentSession => ({
  ...toSession(row),
  viewer_json: typeof row.viewer_json === "string" ? row.viewer_json : null,
});

/**
 * Agent conversation persistence, scoped to one user on every statement. Turns hold only the
 * question or answer text and the run ids they referenced; cards are re-resolved on read.
 */
export class AgentSessionStore {
  private readonly db: SqliteDatabase;
  private readonly now: () => Date;

  constructor(db: SqliteDatabase, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  create(userId: string, title: string, viewerJson: string | null = null): StoredAgentSession {
    const at = this.now().toISOString();
    const session: StoredAgentSession = {
      id: randomUUID(),
      title,
      viewer_json: viewerJson,
      created_at: at,
      updated_at: at,
    };
    this.db
      .prepare(
        "INSERT INTO kernel_agent_session(id, user_id, title, viewer_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(session.id, userId, title, viewerJson, at, at);
    return session;
  }

  find(userId: string, sessionId: string): AgentSessionRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM kernel_agent_session WHERE id = ? AND user_id = ?")
      .get(sessionId, userId) as Row | undefined | null;
    return row ? toSession(row) : undefined;
  }

  findWithScope(userId: string, sessionId: string): StoredAgentSession | undefined {
    const row = this.db
      .prepare("SELECT * FROM kernel_agent_session WHERE id = ? AND user_id = ?")
      .get(sessionId, userId) as Row | undefined | null;
    return row ? toStoredSession(row) : undefined;
  }

  list(userId: string): AgentSessionRecord[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM kernel_agent_session WHERE user_id = ? ORDER BY updated_at DESC, id LIMIT 200",
        )
        .all(userId) as Row[]
    ).map(toSession);
  }

  turns(userId: string, sessionId: string): StoredAgentTurn[] {
    return (
      this.db
        .prepare(
          "SELECT t.* FROM kernel_agent_turn t JOIN kernel_agent_session s ON s.id = t.session_id WHERE t.session_id = ? AND s.user_id = ? ORDER BY t.id",
        )
        .all(sessionId, userId) as Row[]
    ).map((row) => ({
      id: Number(row.id),
      role: row.role === "assistant" ? "assistant" : "user",
      content: String(row.content),
      ...decodeReferences(String(row.run_ids_json)),
      created_at: String(row.created_at),
      viewer_json: typeof row.viewer_json === "string" ? row.viewer_json : null,
      context_turn_id:
        row.context_turn_id === null || row.context_turn_id === undefined
          ? null
          : Number(row.context_turn_id),
      context_turn_ids:
        typeof row.context_turn_ids_json === "string"
          ? (JSON.parse(row.context_turn_ids_json) as unknown[]).map(Number)
          : null,
    }));
  }

  /** Appends a turn to the user's own session and returns its id. */
  appendTurn(
    userId: string,
    sessionId: string,
    role: AgentTurnRecord["role"],
    content: string,
    runIds: readonly string[],
    viewerJson: string | null = null,
    contextTurnIds: readonly number[] | null = null,
    presented?: ReadonlySet<string>,
  ): number {
    const at = this.now().toISOString();
    const row = this.db
      .prepare(
        "INSERT INTO kernel_agent_turn(session_id, role, content, run_ids_json, viewer_json, context_turn_id, context_turn_ids_json, created_at) SELECT id, ?, ?, ?, ?, ?, ?, ? FROM kernel_agent_session WHERE id = ? AND user_id = ? RETURNING id",
      )
      .get(
        role,
        content,
        JSON.stringify(runIds.map((id) => (presented && !presented.has(id) ? { hidden: id } : id))),
        viewerJson,
        contextTurnIds ? (contextTurnIds.at(-1) ?? 0) : null,
        contextTurnIds ? JSON.stringify(contextTurnIds) : null,
        at,
        sessionId,
        userId,
      ) as Row | undefined | null;
    if (!row) throw new Error("Agent session is not owned by the user");
    this.db
      .prepare("UPDATE kernel_agent_session SET updated_at = ? WHERE id = ? AND user_id = ?")
      .run(at, sessionId, userId);
    return Number(row.id);
  }

  delete(userId: string, sessionId: string): boolean {
    const found = this.find(userId, sessionId);
    if (found)
      this.db
        .prepare("DELETE FROM kernel_agent_session WHERE id = ? AND user_id = ?")
        .run(sessionId, userId);
    return found !== undefined;
  }
}
