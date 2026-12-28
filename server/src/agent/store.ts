import { randomUUID } from "node:crypto";
import { RecordCellsSchema, type RecordCell } from "../protocol/agent.ts";
import type {
  AgentProposal,
  AgentSessionRecord,
  AgentTurnReceipt,
  ProposalEffect,
  ProposalStatus,
  TraceStep,
  TurnError,
  TurnStatus,
} from "../protocol/agent.ts";
import { transaction, type SqliteDatabase } from "../storage/sqlite.ts";
import { AgentRequestError, turnEnds } from "./errors.ts";
import type { ProviderMessage } from "./provider.ts";

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : undefined);
const decoded = <T>(value: unknown) =>
  typeof value === "string" ? (JSON.parse(value) as T) : undefined;

function storedCells(json: unknown): RecordCell[] | undefined {
  if (json == null) return;
  const value = decoded(json);
  return RecordCellsSchema.parse(Array.isArray(value) ? value : [value]);
}

export interface StoredSession extends AgentSessionRecord {
  /** Everything the session holds was gathered under this grant. */
  grant_json: string;
}

/**
 * A proposal with the request it is planned from. The request may name what its user could read when
 * they asked and may not read now, so it stays beside what a reader is shown and never inside it.
 */
export interface StoredProposal {
  proposal: AgentProposal;
  input: Record<string, unknown>;
}

export interface StoredTurn {
  id: number;
  role: "user" | "assistant";
  content: string;
  created_at: string;
  status: TurnStatus;
  error?: TurnError;
  trace: TraceStep[];
  /** What the model was sent and answered; absent on a turn that ended before any was kept. */
  messages?: ProviderMessage[];
  attachments?: string[];
  /** The size of the conversation once the turn had ended, in tokens. */
  context_tokens?: number;
  /** The publication an answer began on, as far as it was recorded. */
  publication_version?: string;
  /** Every card the turn depends on, in the order it came to them. */
  references: { card_id: string; presented: boolean; records?: RecordCell[] }[];
}

interface NewTurn {
  userId: string;
  /** Opens a new session under this title when `session` is absent. */
  title: string;
  /** The session as it was admitted. */
  session?: StoredSession;
  message: string;
  grantJson: string;
  /** Cards the question itself is about. */
  cardIds: readonly string[];
  idempotencyKey?: string;
  leaseMs: number;
  /** Turns that may run at once, for the user and for everyone. */
  limits: { user: number; total: number };
}

interface TurnProgress {
  trace: readonly TraceStep[];
  content: string;
  messages: readonly ProviderMessage[];
  contextTokens: number;
  publicationVersion: string | undefined;
}

/** The card a reference `r` stands for; the runs beside it only say what it was made from. */
const CARD_ID = "coalesce(r.attribution_id, r.presentation_id, r.comparison_id, r.run_id)";
const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Far longer than any write takes; an execution still open then lost its process. */
const EXECUTION_TTL_MS = 10 * 60 * 1000;

const sessionBusy = () =>
  new AgentRequestError(409, "SESSION_BUSY", "该会话正在生成回复，请稍后重试");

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

const toProposal = (row: Row): StoredProposal => ({
  proposal: {
    id: String(row.id),
    turn_id: Number(row.turn_id),
    tool: String(row.tool_name),
    effect: String(row.effect) as ProposalEffect,
    title: String(row.title),
    digest: String(row.digest),
    status: String(row.status) as ProposalStatus,
    ...(text(row.result_json) && { result: decoded<Record<string, string>>(row.result_json) }),
    ...(text(row.error_message) && { error_message: text(row.error_message) }),
    created_at: String(row.created_at),
    ...(text(row.resolved_at) && { resolved_at: text(row.resolved_at) }),
  },
  input: decoded<Record<string, unknown>>(row.input_json) ?? {},
});

/**
 * Sessions, their turns, the cards and proposals of each. Every write to a running turn applies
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
    return row && { ...toSession(row), grant_json: String(row.grant_json) };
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
   * `questionId` is absent when `idempotencyKey` had already started the turn. A session that moved on
   * since it was admitted is refused: what it holds now was not judged.
   */
  begin(turn: NewTurn): { receipt: AgentTurnReceipt; questionId?: number } {
    return transaction(this.db, () => {
      const { userId, grantJson, idempotencyKey } = turn;
      const repeated = idempotencyKey && this.startedBy(userId, idempotencyKey, turn.session?.id);
      if (repeated) return { receipt: repeated };
      const at = this.at();
      const sessionId = turn.session?.id ?? randomUUID();
      if (!turn.session)
        this.db
          .prepare(
            "INSERT INTO kernel_agent_session(id, user_id, title, grant_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(sessionId, userId, turn.title, grantJson, at, at);
      else if (
        !this.row(
          "UPDATE kernel_agent_session SET updated_at = ?, grant_json = ? WHERE id = ? AND user_id = ? AND grant_json = ? AND updated_at = ? RETURNING id",
          at,
          grantJson,
          sessionId,
          userId,
          turn.session.grant_json,
          turn.session.updated_at,
        )
      )
        throw this.find(userId, sessionId)
          ? sessionBusy()
          : new AgentRequestError(404, "NOT_FOUND", "会话不存在或已删除");
      const question = this.row(
        "INSERT INTO kernel_agent_turn(session_id, role, content, created_at) VALUES (?, 'user', ?, ?) RETURNING id",
        sessionId,
        turn.message,
        at,
      )!;
      const questionId = Number(question.id);
      for (const cardId of turn.cardIds) this.retain(userId, questionId, cardId);
      const answer = this.row(
        "INSERT INTO kernel_agent_turn(session_id, role, content, status, lease_expires_at, idempotency_key, created_at) VALUES (?, 'assistant', '', 'running', ?, ?, ?) ON CONFLICT DO NOTHING RETURNING id",
        sessionId,
        this.at(turn.leaseMs),
        idempotencyKey ?? null,
        at,
      );
      if (!answer) throw sessionBusy();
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
          title: turn.session?.title ?? turn.title,
          turn_id: Number(answer.id),
          status: "running",
        },
        questionId,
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

  /** The session of a running turn now also holds what `grantJson` lets its user see. */
  widen(turnId: number, grantJson: string): void {
    this.db
      .prepare(
        "UPDATE kernel_agent_session SET grant_json = ? WHERE id = (SELECT session_id FROM kernel_agent_turn WHERE id = ? AND status = 'running')",
      )
      .run(grantJson, turnId);
  }

  saveProgress(turnId: number, progress: TurnProgress): void {
    this.db
      .prepare(
        "UPDATE kernel_agent_turn SET trace_json = ?, content = ?, messages_json = ?, context_tokens = ?, publication_version = ? WHERE id = ? AND status = 'running'",
      )
      .run(
        JSON.stringify(progress.trace),
        progress.content,
        JSON.stringify(progress.messages),
        progress.contextTokens,
        progress.publicationVersion ?? null,
        turnId,
      );
  }

  saveQuestion(turnId: number, messages: readonly ProviderMessage[], attachments: string[]): void {
    this.db
      .prepare(
        "UPDATE kernel_agent_turn SET messages_json = ?, attachments_json = ? WHERE id = ? AND role = 'user'",
      )
      .run(
        JSON.stringify(messages),
        attachments.length ? JSON.stringify(attachments) : null,
        turnId,
      );
  }

  /** Replaces what a turn the running one builds on keeps for the model. */
  saveMessages(turnId: number, messages: readonly ProviderMessage[]): void {
    this.db
      .prepare("UPDATE kernel_agent_turn SET messages_json = ? WHERE id = ?")
      .run(JSON.stringify(messages), turnId);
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
   * Makes a turn depend on one of the user's cards, which keeps the card's runs from being purged.
   * A comparison also keeps the run it is measured against, an attribution every run it read.
   * `presented` once the turn shows the card.
   */
  retain(
    userId: string,
    turnId: number,
    cardId: string,
    show: boolean | RecordCell[] = false,
  ): RecordCell[] | undefined {
    let cell: string | null = null;
    if (Array.isArray(show)) {
      const prior = this.row(
        `SELECT record_cell_json FROM kernel_agent_turn_run r WHERE turn_id = ? AND ${CARD_ID} = ?`,
        turnId,
        cardId,
      );
      const cells = storedCells(prior?.record_cell_json) ?? [];
      for (const next of RecordCellsSchema.parse(show)) {
        if (!cells.some((c) => c.measure === next.measure && c.row === next.row)) cells.push(next);
      }
      cell = JSON.stringify(cells);
    }
    const values = [turnId, Number(!!show), cell, cardId, userId];
    const card = this.row(
      `INSERT INTO kernel_agent_turn_run(turn_id, run_id, comparison_id, presentation_id, attribution_id, presented, record_cell_json)
       SELECT ?, id, NULL, NULL, NULL, ?, ? FROM kernel_run WHERE id = ? AND user_id = ?
       UNION ALL
       SELECT ?, c.base_run_id, c.id, NULL, NULL, ?, ? FROM kernel_run_comparison c JOIN kernel_run b ON b.id = c.base_run_id WHERE c.id = ? AND b.user_id = ?
       UNION ALL
       SELECT ?, p.base_run_id, p.comparison_id, p.id, NULL, ?, ? FROM kernel_run_presentation p JOIN kernel_run b ON b.id = p.base_run_id WHERE p.id = ? AND b.user_id = ?
       UNION ALL
       SELECT ?, base_run_id, comparison_id, NULL, id, ?, ? FROM kernel_attribution WHERE id = ? AND user_id = ?
       ON CONFLICT(turn_id, coalesce(attribution_id, presentation_id, comparison_id, run_id)) DO UPDATE
       SET presented = max(presented, excluded.presented),
           record_cell_json = coalesce(excluded.record_cell_json,record_cell_json)
       RETURNING record_cell_json`,
      ...values,
      ...values,
      ...values,
      ...values,
    );
    if (!card) throw new Error("A turn may only depend on a stored card of its user");
    this.db
      .prepare(
        `INSERT OR IGNORE INTO kernel_agent_turn_run(turn_id, run_id)
         SELECT ?, c.reference_run_id FROM kernel_run_comparison c WHERE c.id = ?
         UNION ALL
         SELECT ?, c.reference_run_id FROM kernel_run_presentation p JOIN kernel_run_comparison c ON c.id = p.comparison_id WHERE p.id = ?`,
      )
      .run(turnId, cardId, turnId, cardId);
    return storedCells(card.record_cell_json);
  }

  turns(userId: string, sessionId: string): StoredTurn[] {
    const rows = this.db
      .prepare(
        `SELECT r.turn_id, ${CARD_ID} AS card_id, r.presented, r.record_cell_json
         FROM kernel_agent_turn_run r JOIN kernel_agent_turn t ON t.id = r.turn_id
         WHERE t.session_id = ? ORDER BY r.rowid`,
      )
      .all(sessionId) as Row[];
    const references = Map.groupBy(rows, (row) => Number(row.turn_id));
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
      trace: decoded<TraceStep[]>(row.trace_json) ?? [],
      ...(text(row.attachments_json) && { attachments: decoded<string[]>(row.attachments_json) }),
      ...(text(row.messages_json) && {
        messages: decoded<ProviderMessage[]>(row.messages_json),
      }),
      ...(row.context_tokens !== null && { context_tokens: Number(row.context_tokens) }),
      ...(text(row.publication_version) && {
        publication_version: text(row.publication_version),
      }),
      references: (references.get(Number(row.id)) ?? []).map((r) => ({
        card_id: String(r.card_id),
        presented: Number(r.presented) === 1,
        ...(r.record_cell_json != null && {
          records: storedCells(r.record_cell_json),
        }),
      })),
    }));
  }

  addProposal(
    userId: string,
    turnId: number,
    {
      input,
      ...proposal
    }: Pick<AgentProposal, "id" | "tool" | "effect" | "title" | "digest"> &
      Pick<StoredProposal, "input">,
  ): StoredProposal {
    const row = this.row(
      "INSERT INTO kernel_agent_proposal(id, session_id, turn_id, user_id, tool_name, effect, title, input_json, digest, created_at) SELECT ?, session_id, id, ?, ?, ?, ?, ?, ?, ? FROM kernel_agent_turn WHERE id = ? RETURNING *",
      proposal.id,
      userId,
      proposal.tool,
      proposal.effect,
      proposal.title,
      JSON.stringify(input),
      proposal.digest,
      this.at(),
      turnId,
    );
    if (!row) throw new Error("A proposal belongs to a stored turn");
    return toProposal(row);
  }

  proposals(userId: string, sessionId: string): StoredProposal[] {
    this.expireProposals(userId);
    return (
      this.db
        .prepare(
          "SELECT * FROM kernel_agent_proposal WHERE session_id = ? AND user_id = ? ORDER BY rowid",
        )
        .all(sessionId, userId) as Row[]
    ).map(toProposal);
  }

  findProposal(userId: string, id: string): (StoredProposal & { sessionId: string }) | undefined {
    this.expireProposals(userId);
    const row = this.row(
      "SELECT * FROM kernel_agent_proposal WHERE id = ? AND user_id = ?",
      id,
      userId,
    );
    return row && { ...toProposal(row), sessionId: String(row.session_id) };
  }

  /**
   * Moves a pending proposal on, as its user `confirmed` it; undefined when it was no longer
   * pending, whoever moved it.
   */
  takeProposal(
    userId: string,
    id: string,
    status: Extract<ProposalStatus, "executing" | "dismissed">,
    confirmed?: Pick<AgentProposal, "title" | "digest"> & Pick<StoredProposal, "input">,
  ): StoredProposal | undefined {
    const row = this.row(
      "UPDATE kernel_agent_proposal SET status = ?, resolved_at = ?, error_message = NULL, title = coalesce(?, title), input_json = coalesce(?, input_json), digest = coalesce(?, digest) WHERE id = ? AND user_id = ? AND status = 'pending' RETURNING *",
      status,
      this.at(),
      confirmed?.title ?? null,
      confirmed ? JSON.stringify(confirmed.input) : null,
      confirmed?.digest ?? null,
      id,
      userId,
    );
    return row && toProposal(row);
  }

  /** Ends the execution `takeProposal` opened; a failed one may be confirmed again. */
  finishProposal(
    id: string,
    outcome: { result: Record<string, string> } | { error: string },
  ): StoredProposal {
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
