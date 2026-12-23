import { randomUUID } from "node:crypto";
import type {
  AgentProposal,
  AgentSessionRecord,
  AgentTurnReceipt,
  ProposalDetail,
  ProposalEffect,
  ProposalStatus,
  TraceStep,
  TurnError,
  TurnStatus,
} from "../protocol/agent.ts";
import { transaction, type SqliteDatabase } from "../storage/sqlite.ts";
import type { Brief, StoredBlock } from "./brief.ts";
import { AgentRequestError, turnEnds } from "./errors.ts";

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const decoded = <T>(value: unknown) =>
  typeof value === "string" ? (JSON.parse(value) as T) : undefined;

export interface StoredSession extends AgentSessionRecord {
  /** The viewer the session was opened under. */
  viewer_json: string;
}

/** A card a turn depends on. */
interface StoredReference {
  card_id: string;
  /** Set once the model has seen the card's figures. */
  evidence_id?: string;
  presented: boolean;
}

export interface StoredTurn {
  id: number;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  status: TurnStatus;
  error?: TurnError;
  trace: TraceStep[];
  /** Absent on a turn recorded before briefs had blocks. */
  blocks?: StoredBlock[];
  /** The viewer the turn ran under; the session's when the turn recorded none. */
  viewer_json: string | null;
  /** Exact turn ids included in the prompt that produced this turn. */
  context_turn_ids: number[];
  references: StoredReference[];
}

interface NewTurn {
  userId: string;
  /** Opens a new session under this title when `sessionId` is absent. */
  title: string;
  sessionId?: string;
  message: string;
  viewerJson: string;
  contextTurnIds: readonly number[];
  /** Cards the question itself is about. */
  cardIds: readonly string[];
  idempotencyKey?: string;
  leaseMs: number;
  /** Turns that may run at once, for the user and for everyone. */
  limits: { user: number; total: number };
}

interface TurnProgress extends Brief {
  trace: readonly TraceStep[];
}

/** The card a reference `r` stands for; the runs beside it only say what it was made from. */
const CARD_ID = "coalesce(r.attribution_id, r.comparison_id, r.run_id)";
const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Far longer than any write takes; an execution still open then lost its process. */
const EXECUTION_TTL_MS = 10 * 60 * 1000;

const toSession = (row: Row): AgentSessionRecord => ({
  id: String(row.id),
  title: String(row.title),
  created_at: String(row.created_at),
  updated_at: String(row.updated_at),
});

const toReceipt = (row: Row): AgentTurnReceipt => ({
  session_id: String(row.session_id),
  title: String(row.title),
  turn_id: Number(row.id),
  status: String(row.status) as TurnStatus,
});

const toProposal = (row: Row): AgentProposal => ({
  id: String(row.id),
  turn_id: Number(row.turn_id),
  tool: String(row.tool_name),
  effect: String(row.effect) as ProposalEffect,
  title: String(row.title),
  preview: decoded<ProposalDetail[]>(row.preview_json) ?? [],
  input: decoded<Record<string, unknown>>(row.input_json) ?? {},
  status: String(row.status) as ProposalStatus,
  ...(text(row.result_json) && { result: decoded<Record<string, string>>(row.result_json) }),
  ...(text(row.error_message) && { error_message: text(row.error_message) }),
  created_at: String(row.created_at),
  ...(text(row.resolved_at) && { resolved_at: text(row.resolved_at) }),
});

/**
 * Sessions, their turns, the evidence and proposals of each. Every write to a running turn applies
 * only while it still runs, so a turn that was cancelled or reclaimed elsewhere keeps that outcome.
 */
export class AgentSessionStore {
  private readonly db: SqliteDatabase;
  private readonly now: () => Date;

  constructor(db: SqliteDatabase, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  private at(offsetMs = 0): string {
    return new Date(this.now().getTime() + offsetMs).toISOString();
  }

  private row(sql: string, ...args: (string | number | null)[]): Row | undefined {
    return (this.db.prepare(sql).get(...args) as Row | null | undefined) ?? undefined;
  }

  find(userId: string, sessionId: string): StoredSession | undefined {
    const row = this.row(
      "SELECT * FROM kernel_agent_session WHERE id = ? AND user_id = ?",
      sessionId,
      userId,
    );
    return row && { ...toSession(row), viewer_json: String(row.viewer_json) };
  }

  list(userId: string): AgentSessionRecord[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM kernel_agent_session WHERE user_id = ? ORDER BY updated_at DESC, id",
        )
        .all(userId) as Row[]
    ).map(toSession);
  }

  delete(userId: string, sessionId: string): boolean {
    return (
      this.row(
        "DELETE FROM kernel_agent_session WHERE id = ? AND user_id = ? RETURNING id",
        sessionId,
        userId,
      ) !== undefined
    );
  }

  /** The assistant turn an idempotency key already started, in one session or any of the user's. */
  startedBy(userId: string, key: string, sessionId?: string): AgentTurnReceipt | undefined {
    const row = this.row(
      "SELECT t.id, t.session_id, t.status, s.title FROM kernel_agent_turn t JOIN kernel_agent_session s ON s.id = t.session_id WHERE s.user_id = ? AND t.idempotency_key = ? AND t.session_id = coalesce(?, t.session_id) ORDER BY t.id LIMIT 1",
      userId,
      key,
      sessionId ?? null,
    );
    return row && toReceipt(row);
  }

  /** An assistant turn of the user, with the session it belongs to. */
  receipt(userId: string, turnId: number): AgentTurnReceipt | undefined {
    const row = this.row(
      "SELECT t.id, t.session_id, t.status, s.title FROM kernel_agent_turn t JOIN kernel_agent_session s ON s.id = t.session_id WHERE t.id = ? AND s.user_id = ? AND t.role = 'assistant'",
      turnId,
      userId,
    );
    return row && toReceipt(row);
  }

  runningTurn(sessionId: string): number | undefined {
    const row = this.row(
      "SELECT id FROM kernel_agent_turn WHERE session_id = ? AND role = 'assistant' AND status = 'running'",
      sessionId,
    );
    return row && Number(row.id);
  }

  /**
   * Records a question and the running turn that answers it, opening a session for them if needed.
   * `started` is false when `idempotencyKey` had already started the turn.
   */
  begin(turn: NewTurn): { receipt: AgentTurnReceipt; started: boolean } {
    return transaction(this.db, () => {
      const { userId, viewerJson, idempotencyKey } = turn;
      const repeated = idempotencyKey && this.startedBy(userId, idempotencyKey, turn.sessionId);
      if (repeated) return { receipt: repeated, started: false };
      const at = this.at();
      const sessionId = turn.sessionId ?? randomUUID();
      if (!turn.sessionId)
        this.db
          .prepare(
            "INSERT INTO kernel_agent_session(id, user_id, title, viewer_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(sessionId, userId, turn.title, viewerJson, at, at);
      const session = this.row(
        "UPDATE kernel_agent_session SET updated_at = ? WHERE id = ? AND user_id = ? RETURNING title",
        at,
        sessionId,
        userId,
      );
      if (!session) throw new AgentRequestError(404, "NOT_FOUND", "会话不存在或已删除");
      const question = this.row(
        "INSERT INTO kernel_agent_turn(session_id, role, content, viewer_json, context_turn_ids_json, created_at) VALUES (?, 'user', ?, ?, ?, ?) RETURNING id",
        sessionId,
        turn.message,
        viewerJson,
        JSON.stringify(turn.contextTurnIds),
        at,
      )!;
      const questionId = Number(question.id);
      for (const cardId of turn.cardIds) this.retain(userId, questionId, cardId);
      const answer = this.row(
        "INSERT INTO kernel_agent_turn(session_id, role, content, status, viewer_json, context_turn_ids_json, lease_expires_at, idempotency_key, created_at) VALUES (?, 'assistant', '', 'running', ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id",
        sessionId,
        viewerJson,
        JSON.stringify([...turn.contextTurnIds, questionId]),
        this.at(turn.leaseMs),
        idempotencyKey ?? null,
        at,
      );
      if (!answer)
        throw new AgentRequestError(409, "SESSION_BUSY", "该会话正在生成回复，请稍后重试");
      const running = this.row(
        "SELECT count(*) AS total, sum(s.user_id = ?) AS own FROM kernel_agent_turn t JOIN kernel_agent_session s ON s.id = t.session_id WHERE t.role = 'assistant' AND t.status = 'running'",
        userId,
      )!;
      if (Number(running.own) > turn.limits.user || Number(running.total) > turn.limits.total)
        throw new AgentRequestError(
          429,
          "TOO_MANY_REQUESTS",
          "正在运行的对话过多，请等待其中一个完成后重试",
        );
      return {
        receipt: {
          session_id: sessionId,
          title: String(session.title),
          turn_id: Number(answer.id),
          status: "running",
        },
        started: true,
      };
    });
  }

  /** Extends the lease of a running turn; false once it no longer runs. */
  renew(turnId: number, leaseMs: number): boolean {
    return (
      this.row(
        "UPDATE kernel_agent_turn SET lease_expires_at = ? WHERE id = ? AND status = 'running' RETURNING id",
        this.at(leaseMs),
        turnId,
      ) !== undefined
    );
  }

  /** Fails every running turn whose process stopped renewing it; `held` ones run in this process. */
  reclaim(held: Iterable<number>): void {
    const { status, code, message } = turnEnds.interrupted();
    this.db
      .prepare(
        "UPDATE kernel_agent_turn SET status = ?, error_code = ?, error_message = ?, lease_expires_at = NULL WHERE role = 'assistant' AND status = 'running' AND lease_expires_at <= ? AND id NOT IN (SELECT value FROM json_each(?))",
      )
      .run(status, code, message, this.at(), JSON.stringify([...held]));
  }

  /** The turn now also holds what `viewerJson` could see. */
  widen(turnId: number, viewerJson: string): void {
    this.db
      .prepare("UPDATE kernel_agent_turn SET viewer_json = ? WHERE id = ? AND status = 'running'")
      .run(viewerJson, turnId);
  }

  saveProgress(turnId: number, { trace, content, blocks }: TurnProgress): void {
    this.db
      .prepare(
        "UPDATE kernel_agent_turn SET trace_json = ?, content = ?, brief_json = ? WHERE id = ? AND status = 'running'",
      )
      .run(JSON.stringify(trace), content, JSON.stringify(blocks), turnId);
  }

  /** Ends a running turn; false when something else already did. */
  settle(turnId: number, status: Exclude<TurnStatus, "running">, error?: TurnError): boolean {
    return transaction(this.db, () => {
      const row = this.row(
        "UPDATE kernel_agent_turn SET status = ?, error_code = ?, error_message = ?, lease_expires_at = NULL WHERE id = ? AND status = 'running' RETURNING session_id",
        status,
        error?.code ?? null,
        error?.message ?? null,
        turnId,
      );
      if (row)
        this.db
          .prepare("UPDATE kernel_agent_session SET updated_at = ? WHERE id = ?")
          .run(this.at(), String(row.session_id));
      return row !== undefined;
    });
  }

  /**
   * Files a card the model has seen as evidence of the turn. A card keeps one evidence id for the
   * whole session, however often it is seen again. `presented` once the answer exhibits it.
   */
  addEvidence(userId: string, turnId: number, cardId: string, presented = false): string {
    return transaction(this.db, () => {
      const ledger = this.row(
        `SELECT max(CASE WHEN ${CARD_ID} = ? THEN r.handle END) AS known,
                max(CAST(substr(r.handle, 2) AS INTEGER)) AS last
         FROM kernel_agent_turn_run r JOIN kernel_agent_turn t ON t.id = r.turn_id
         WHERE t.session_id = (SELECT session_id FROM kernel_agent_turn WHERE id = ?)`,
        cardId,
        turnId,
      )!;
      const evidenceId = text(ledger.known) ?? `E${Number(ledger.last ?? 0) + 1}`;
      this.retain(userId, turnId, cardId, evidenceId, presented);
      return evidenceId;
    });
  }

  /**
   * Makes a turn depend on one of the user's cards, which keeps the card's runs from being purged.
   * A comparison also keeps the run it is measured against, an attribution every run it read.
   */
  retain(
    userId: string,
    turnId: number,
    cardId: string,
    evidenceId: string | null = null,
    presented = false,
  ): void {
    const values = [turnId, evidenceId, Number(presented), cardId, userId];
    const card = this.row(
      `INSERT INTO kernel_agent_turn_run(turn_id, run_id, comparison_id, attribution_id, handle, presented)
       SELECT ?, id, NULL, NULL, ?, ? FROM kernel_run WHERE id = ? AND user_id = ?
       UNION ALL
       SELECT ?, c.base_run_id, c.id, NULL, ?, ? FROM kernel_run_comparison c JOIN kernel_run b ON b.id = c.base_run_id WHERE c.id = ? AND b.user_id = ?
       UNION ALL
       SELECT ?, base_run_id, comparison_id, id, ?, ? FROM kernel_attribution WHERE id = ? AND user_id = ?
       ON CONFLICT(turn_id, coalesce(attribution_id, comparison_id, run_id)) DO UPDATE
       SET handle = coalesce(handle, excluded.handle), presented = max(presented, excluded.presented)
       RETURNING turn_id`,
      ...values,
      ...values,
      ...values,
    );
    if (!card) throw new Error("A turn may only depend on a stored card of its user");
    this.db
      .prepare(
        "INSERT OR IGNORE INTO kernel_agent_turn_run(turn_id, run_id) SELECT ?, reference_run_id FROM kernel_run_comparison WHERE id = ?",
      )
      .run(turnId, cardId);
  }

  turns(userId: string, sessionId: string): StoredTurn[] {
    const references = new Map<number, StoredReference[]>();
    // A run that is only the reference side of a comparison is judged with the comparison itself.
    const rows = this.db
      .prepare(
        `SELECT r.turn_id, ${CARD_ID} AS card_id, r.handle, r.presented
         FROM kernel_agent_turn_run r JOIN kernel_agent_turn t ON t.id = r.turn_id
         WHERE t.session_id = ? AND (r.handle IS NOT NULL OR NOT EXISTS (
           SELECT 1 FROM kernel_agent_turn_run x JOIN kernel_run_comparison c ON c.id = x.comparison_id
           WHERE x.turn_id = r.turn_id AND c.reference_run_id = r.run_id AND ${CARD_ID} = r.run_id
         ))
         ORDER BY r.rowid`,
      )
      .all(sessionId) as Row[];
    for (const row of rows) {
      const list = references.get(Number(row.turn_id)) ?? [];
      references.set(Number(row.turn_id), list);
      list.push({
        card_id: String(row.card_id),
        ...(text(row.handle) && { evidence_id: text(row.handle) }),
        presented: Number(row.presented) === 1,
      });
    }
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
      created_at: String(row.created_at),
      status: String(row.status) as TurnStatus,
      ...(text(row.error_code) && {
        error: { code: String(row.error_code), message: text(row.error_message) ?? "" },
      }),
      // Older turns also recorded what the model reasoned, which is not for anyone to read.
      trace: (decoded<(TraceStep | { kind: "reasoning" })[]>(row.trace_json) ?? []).filter(
        (step) => step.kind !== "reasoning",
      ),
      ...(text(row.brief_json) && { blocks: decoded<StoredBlock[]>(row.brief_json) }),
      viewer_json: text(row.viewer_json) ?? null,

      context_turn_ids: decoded<number[]>(row.context_turn_ids_json) ?? [],
      references: references.get(Number(row.id)) ?? [],
    }));
  }

  addProposal(
    userId: string,
    turnId: number,
    proposal: Pick<AgentProposal, "id" | "tool" | "effect" | "title" | "preview" | "input">,
  ): AgentProposal {
    const row = this.row(
      "INSERT INTO kernel_agent_proposal(id, session_id, turn_id, user_id, tool_name, effect, title, preview_json, input_json, created_at) SELECT ?, session_id, id, ?, ?, ?, ?, ?, ?, ? FROM kernel_agent_turn WHERE id = ? RETURNING *",
      proposal.id,
      userId,
      proposal.tool,
      proposal.effect,
      proposal.title,
      JSON.stringify(proposal.preview),
      JSON.stringify(proposal.input),
      this.at(),
      turnId,
    );
    if (!row) throw new Error("A proposal belongs to a stored turn");
    return toProposal(row);
  }

  proposals(userId: string, sessionId: string): AgentProposal[] {
    this.expireProposals(userId);
    return (
      this.db
        .prepare(
          "SELECT * FROM kernel_agent_proposal WHERE session_id = ? AND user_id = ? ORDER BY rowid",
        )
        .all(sessionId, userId) as Row[]
    ).map(toProposal);
  }

  findProposal(
    userId: string,
    id: string,
  ): { proposal: AgentProposal; sessionId: string } | undefined {
    this.expireProposals(userId);
    const row = this.row(
      "SELECT * FROM kernel_agent_proposal WHERE id = ? AND user_id = ?",
      id,
      userId,
    );
    return row && { proposal: toProposal(row), sessionId: String(row.session_id) };
  }

  /**
   * Moves a pending proposal on, as its user `revised` it; undefined when it was no longer pending,
   * whoever moved it.
   */
  takeProposal(
    userId: string,
    id: string,
    status: Extract<ProposalStatus, "executing" | "dismissed">,
    revised?: Pick<AgentProposal, "title" | "preview" | "input">,
  ): AgentProposal | undefined {
    const row = this.row(
      "UPDATE kernel_agent_proposal SET status = ?, resolved_at = ?, error_message = NULL, title = coalesce(?, title), preview_json = coalesce(?, preview_json), input_json = coalesce(?, input_json) WHERE id = ? AND user_id = ? AND status = 'pending' RETURNING *",
      status,
      this.at(),
      revised?.title ?? null,
      revised ? JSON.stringify(revised.preview) : null,
      revised ? JSON.stringify(revised.input) : null,
      id,
      userId,
    );
    return row && toProposal(row);
  }

  /** Ends the execution `takeProposal` opened; a failed one may be confirmed again. */
  finishProposal(
    id: string,
    outcome: { result: Record<string, string> } | { error: string },
  ): AgentProposal {
    const row =
      "result" in outcome
        ? this.row(
            "UPDATE kernel_agent_proposal SET status = 'executed', result_json = ?, resolved_at = ? WHERE id = ? RETURNING *",
            JSON.stringify(outcome.result),
            this.at(),
            id,
          )
        : this.row(
            "UPDATE kernel_agent_proposal SET status = 'pending', error_message = ?, resolved_at = NULL WHERE id = ? RETURNING *",
            outcome.error,
            id,
          );
    if (!row) throw new AgentRequestError(404, "NOT_FOUND", "提案不存在或已删除");
    return toProposal(row);
  }

  private expireProposals(userId: string): void {
    this.db
      .prepare(
        "UPDATE kernel_agent_proposal SET status = 'expired', resolved_at = ? WHERE user_id = ? AND status = 'pending' AND created_at <= ?",
      )
      .run(this.at(), userId, this.at(-PROPOSAL_TTL_MS));
    this.db
      .prepare(
        "UPDATE kernel_agent_proposal SET status = 'expired', error_message = '执行中断，结果未知，请核对后重新发起' WHERE user_id = ? AND status = 'executing' AND resolved_at <= ?",
      )
      .run(userId, this.at(-EXECUTION_TTL_MS));
  }
}
