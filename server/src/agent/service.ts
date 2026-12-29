import { agentHandoff, isAttribution } from "@pa/kernel/protocol";
import { z } from "zod";
import type { BriefBoardWriter } from "../kernel/brief_board.ts";
import type { ExecutionEnvelope } from "../kernel/execution.ts";
import type { KernelToolProposal, KernelToolSurface } from "../kernel/tools.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type AgentProposal,
  type AgentSessionRecord,
  type AgentSessionView,
  type AgentStreamEvent,
  type AgentTurnReceipt,
  type AgentTurnView,
  crystallizeBriefInput,
  writeHeadline,
} from "../protocol/agent.ts";
import type { BoardView } from "../protocol/boards.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { CONTEXT_LIMITS, type ContextLimits, MENTION_KINDS, recall, weigh } from "./context.ts";
import { chosenPieces } from "./crystallize.ts";
import { AgentRequestError, isAccessRevoked, isCardRefused, turnEnds } from "./errors.ts";
import type { AgentModelProvider } from "./provider.ts";
import { TurnRun, type TurnRuntime } from "./runner.ts";
import {
  AgentSessionStore,
  type StoredProposal,
  type StoredSession,
  type StoredTurn,
} from "./store.ts";
import {
  type AdmittedSession,
  type AgentContext,
  admitSession,
  SESSION_LOCKED,
  sessionLocked,
  turnView,
} from "./transcript.ts";

const DEFAULT_AGENT_MAX_STEPS = 10;
const DEFAULT_CONCURRENCY = { user: 2, total: 8 };
const LEASE_MS = 45_000;
const HEARTBEAT_MS = 15_000;
const TITLE_LENGTH = 40;

const id = z.string().min(1).max(200);
const agentTurnInput = z.strictObject({
  session_id: z.uuid().optional(),
  message: z.string().trim().min(1).max(4000),
  /** Repeating a request with the same key returns the turn the first one started. */
  idempotency_key: id.optional(),
  /** The card the question is about; the turn is refused when the caller may not open it. */
  handoff: z.strictObject({ run_id: id }).optional(),
  /** The sender authorized revisions of this version only. Never part of a model tool input. */
  direct_edit: z.strictObject({ board_id: id, revision: z.int().positive() }).optional(),
  /** Explicit references are resolved under the sender’s grant before starting a turn. */
  context: z
    .strictObject({
      run_id: id.optional(),
      cards: z.array(id).max(10).optional(),
      board_id: id.optional(),
      unit_id: id.optional(),
      unit_version: id.optional(),
      mentions: z
        .array(z.strictObject({ kind: z.enum(MENTION_KINDS), id, version: id.optional() }))
        .max(10)
        .optional(),
    })
    .refine((c) => !c.unit_version || !!c.unit_id)
    .optional(),
});

/** Minimal audit membrane passed from the runtime so `agent/` stays decoupled from kernel internals. */
export interface AgentAuditBoundary {
  audited<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: { action: string },
    run: () => Promise<{ value: T; audit?: { target_id?: string } }>,
  ): Promise<T>;
  auditedUnlessClaimed<T>(
    principal: Principal,
    envelope: ExecutionEnvelope,
    entry: { action: string },
    run: () => Promise<{ value: T }>,
  ): Promise<T>;
}

export interface KernelAgentServiceOptions {
  lifecycle: {
    readonly signal: AbortSignal;
    run<T>(work: () => Promise<T>): Promise<T>;
  };
  surface: KernelToolSurface;
  provider: AgentModelProvider;
  db: SqliteDatabase;
  agentContext: (p: Principal) => Promise<AgentContext>;
  /** Creates a board of verified pieces with the views it needs: all of it, or nothing. */
  writeBoard: BriefBoardWriter;
  /** Records proposal-confirmation and brief-board boundaries before session admission. */
  audit?: AgentAuditBoundary;
  /** The user as currently authorized. Without it a turn keeps the principal that started it. */
  resolvePrincipal?: (userId: string) => Promise<Principal>;
  maxSteps?: number;
  limits?: ContextLimits;
  /** Turns that may run at once, for one user and for everyone. */
  concurrency?: { user: number; total: number };
  leaseMs?: number;
  heartbeatMs?: number;
  now?: () => Date;
}

/** How a user confirms a proposal. */
export interface ProposalConfirmation {
  /** New wording, for the fields its change lists as editable only. */
  overrides?: Readonly<Record<string, unknown>>;
  /** The change they were shown, when it is no longer the one proposed. */
  expect_digest?: string;
}

const sessionTitle = (message: string) => {
  const line = message.split("\n")[0]?.trim() ?? "";
  return [...line].length > TITLE_LENGTH ? `${[...line].slice(0, TITLE_LENGTH).join("")}…` : line;
};
const notFound = (message: string) => new AgentRequestError(404, "NOT_FOUND", message);

/**
 * The built-in web agent: starts turns that run on their own, lets their user follow, stop and
 * reopen them, and carries out the writes the user confirms.
 */
export class KernelAgentService {
  private readonly lifecycle: KernelAgentServiceOptions["lifecycle"];
  private readonly runtime: TurnRuntime;
  private readonly store: AgentSessionStore;
  private readonly writeBoard: BriefBoardWriter;
  private readonly audit: KernelAgentServiceOptions["audit"];
  private readonly resolvePrincipal: KernelAgentServiceOptions["resolvePrincipal"];
  private readonly concurrency: { user: number; total: number };
  private readonly running = new Map<number, TurnRun>();

  constructor(options: KernelAgentServiceOptions) {
    this.lifecycle = options.lifecycle;
    this.store = new AgentSessionStore(options.db, options.now);
    this.runtime = {
      surface: options.surface,
      provider: options.provider,
      store: this.store,
      agentContext: options.agentContext,
      maxSteps: options.maxSteps ?? DEFAULT_AGENT_MAX_STEPS,
      limits: options.limits ?? CONTEXT_LIMITS,
      leaseMs: options.leaseMs ?? LEASE_MS,
      heartbeatMs: options.heartbeatMs ?? HEARTBEAT_MS,
    };
    this.writeBoard = options.writeBoard;
    this.audit = options.audit;
    this.resolvePrincipal = options.resolvePrincipal;
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  }

  /** Starts the turn that answers a question and returns without waiting for it. */
  start(principal: Principal, rawInput: unknown): Promise<AgentTurnReceipt> {
    return this.lifecycle.run(() => this.startTurn(principal, rawInput));
  }

  private async startTurn(principal: Principal, rawInput: unknown): Promise<AgentTurnReceipt> {
    const parsed = agentTurnInput.safeParse(rawInput);
    if (!parsed.success) throw new AgentRequestError(400, "VALIDATION_ERROR", "对话请求格式不正确");
    const {
      session_id,
      message,
      handoff,
      context = {},
      direct_edit,
      idempotency_key,
    } = parsed.data;
    const { userId } = principal;
    this.reclaim();
    const repeated = idempotency_key && this.store.startedBy(userId, idempotency_key, session_id);
    if (repeated) return repeated;

    const session = session_id ? this.store.find(userId, session_id) : undefined;
    if (session_id && !session) throw notFound("会话不存在或已删除");
    const live = await this.runtime.agentContext(principal);
    const admitted = session && (await this.admit(userId, session, live));
    const ids = new Set(context.cards);
    if (context.run_id) ids.add(context.run_id);
    if (handoff) ids.add(handoff.run_id);
    const mentionKeys = new Set(
      (context.mentions ?? []).map(({ kind, id, version }) =>
        [kind, id, version].filter((part) => part !== undefined).join(":"),
      ),
    );
    if (context.board_id) mentionKeys.add(`board:${context.board_id}`);
    if (direct_edit && !mentionKeys.has(`board:${direct_edit.board_id}`))
      throw new AgentRequestError(400, "VALIDATION_ERROR", "直接修改须引用当前看板或报告");
    if (context.unit_id)
      mentionKeys.add(
        ["metric", context.unit_id, context.unit_version]
          .filter((part) => part !== undefined)
          .join(":"),
      );
    if (ids.size + mentionKeys.size > 10)
      throw new AgentRequestError(400, "VALIDATION_ERROR", "单次提问最多引用 10 项");
    const cards = [];
    for (const runId of ids) {
      const card = await openCard(live, runId);
      if (!card || isAttribution(card))
        throw new AgentRequestError(
          409,
          "HANDOFF_UNAVAILABLE",
          "引用的卡片已失效或无权访问，请移除引用或重新运行分析",
        );
      cards.push(agentHandoff(card));
    }
    const metrics = [
      { id: context.unit_id, version: context.unit_version },
      ...(context.mentions ?? []).filter((m) => m.kind === "metric"),
    ];
    if (metrics.some(({ id, version }) => id && version && !live.metricAt(id, version)))
      throw new AgentRequestError(
        409,
        "HANDOFF_UNAVAILABLE",
        "引用的指标版本已失效或无权访问，请移除引用或重新选择版本",
      );

    // Shutdown may have taken its snapshot of running turns while admission was pending.
    this.lifecycle.signal.throwIfAborted();
    const grantJson = JSON.stringify(live.grant);
    const { receipt, questionId } = this.store.begin({
      userId,
      title: sessionTitle(message),
      session,
      message,
      grantJson,
      cardIds: cards.map((card) => card.run_id),
      idempotencyKey: idempotency_key,
      leaseMs: this.runtime.leaseMs,
      limits: this.concurrency,
    });
    if (questionId === undefined) return receipt;
    const { turns = [], proposals = [] } = admitted ?? {};
    const history = turns.map(recall);
    const last = turns.at(-1);
    const run = new TurnRun(this.runtime, {
      turnId: receipt.turn_id,
      userId,
      principal: () => this.current(principal),
      grantJson,
      history,
      tokens: last?.context_tokens ?? history.reduce((n, t) => n + weigh(t.messages), 0),
      publication: turns.findLast((t) => t.publication_version)?.publication_version,
      questionId,
      prompt: message,
      page: { ...context, cards },
      directEdit: direct_edit && {
        ...direct_edit,
        apply: async (id, digest, signal) => {
          const reader = await this.current(principal);
          signal.throwIfAborted();
          return this.executeProposal(reader, id, { expect_digest: digest }, { signal });
        },
      },
      proposals: proposals
        .map(({ proposal }) => proposal)
        .filter((p) => !p.resolved_at || p.resolved_at >= (last?.created_at ?? "")),
    });
    this.running.set(receipt.turn_id, run);
    void run.finished.then(() => this.running.delete(receipt.turn_id));
    return receipt;
  }

  private current(principal: Principal): Promise<Principal> {
    return this.resolvePrincipal?.(principal.userId) ?? Promise.resolve(principal);
  }

  private reclaim(): void {
    this.store.reclaim(this.running.keys());
  }

  /**
   * Follows a turn from the event after `afterSeq` until it ends, then shows it as its session
   * does. Leaving does not stop it. A turn that another process runs is shown as last saved, with
   * no `done`: its reader comes back for more.
   */
  follow(
    principal: Principal,
    turnId: number,
    afterSeq = 0,
    signal?: AbortSignal,
  ): AsyncGenerator<AgentStreamEvent> {
    const shutdown = this.lifecycle.signal;
    shutdown.throwIfAborted();
    this.reclaim();
    const until = signal ? AbortSignal.any([signal, shutdown]) : shutdown;
    return this.subscription(
      this.followed(principal, this.receipt(principal, turnId), afterSeq, until),
      until,
    );
  }

  /** A paused subscriber owns no work. Each pull may read the database until it yields. */
  private async *subscription(
    events: AsyncGenerator<AgentStreamEvent>,
    signal: AbortSignal,
  ): AsyncGenerator<AgentStreamEvent> {
    try {
      while (!signal.aborted) {
        const next = await this.lifecycle.run(() => events.next());
        if (next.done || signal.aborted) return;
        yield next.value;
      }
    } catch (error) {
      if (!signal.aborted || error !== signal.reason) throw error;
    } finally {
      await events.return(undefined);
    }
  }

  private async *followed(
    principal: Principal,
    { session_id, turn_id }: AgentTurnReceipt,
    afterSeq: number,
    signal: AbortSignal,
  ): AsyncGenerator<AgentStreamEvent> {
    const run = this.running.get(turn_id);
    if (run && (await this.readable(principal, session_id)))
      for await (const { seq, event } of run.live.follow(afterSeq, signal)) yield { ...event, seq };
    if (signal.aborted) return;
    const readable = await this.readable(principal, session_id);
    const turn = readable?.session.turns.find((t) => t.id === turn_id);
    if (readable && turn) {
      const [view] = await this.views(readable.reader, readable.session, [turn]);
      yield { type: "snapshot", turn: view! };
    }
    // The reader of a locked session learns so by reopening it.
    if (turn?.status !== "running") yield { type: "done", session_id };
  }

  /** A session as its user, authorized anew, may read it; undefined when they may not. */
  private async readable(principal: Principal, sessionId: string) {
    try {
      const reader = await this.current(principal);
      const live = await this.runtime.agentContext(reader);
      const stored = this.store.find(principal.userId, sessionId);
      const session = stored && (await admitSession(this.store, principal.userId, stored, live));
      return session && { session, reader };
    } catch (error) {
      if (isAccessRevoked(error)) return undefined;
      throw error;
    }
  }

  /** Stops a running turn, which keeps what it has produced, and waits until it has. */
  async cancel(principal: Principal, turnId: number): Promise<AgentTurnReceipt> {
    const { status } = this.receipt(principal, turnId);
    if (status === "running") {
      const end = turnEnds.cancelled();
      const run = this.running.get(turnId);
      if (run) {
        run.stop(end);
        await run.finished;
      } else this.store.settle(turnId, end.status, { code: end.code, message: end.message });
    }
    return this.receipt(principal, turnId);
  }

  private receipt(principal: Principal, turnId: number): AgentTurnReceipt {
    const receipt = this.store.receipt(principal.userId, turnId);
    if (!receipt) throw notFound("对话轮次不存在或已删除");
    return receipt;
  }

  listSessions(principal: Principal): AgentSessionRecord[] {
    return this.store.list(principal.userId);
  }

  /** The session as its user may read it now, or a refusal of whatever was asked of it. */
  private async admit(
    userId: string,
    session: StoredSession,
    live: AgentContext,
  ): Promise<AdmittedSession> {
    const admitted = await admitSession(this.store, userId, session, live);
    if (!admitted) throw sessionLocked();
    return admitted;
  }

  /** Reopens a session; one its user may no longer read in full comes back locked and empty. */
  async getSession(principal: Principal, sessionId: string): Promise<AgentSessionView | undefined> {
    this.reclaim();
    const session = this.store.find(principal.userId, sessionId);
    if (!session) return undefined;
    const { grant_json: _, ...record } = session;
    const live = await this.runtime.agentContext(principal);
    const admitted = await admitSession(this.store, principal.userId, session, live);
    if (!admitted) return { ...record, turns: [], locked: true, locked_reason: SESSION_LOCKED };
    return { ...record, turns: await this.views(principal, admitted, admitted.turns) };
  }

  /** Some turns of a session as it shows them, each pending proposal planned anew. */
  private async views(
    principal: Principal,
    session: AdmittedSession,
    turns: readonly StoredTurn[],
  ): Promise<AgentTurnView[]> {
    const proposals: AgentProposal[] = [];
    for (const stored of session.proposals)
      if (turns.some((t) => t.id === stored.proposal.turn_id))
        proposals.push(await this.reviewed(principal, stored));
    return turns.map((t) => turnView(t, session, proposals));
  }

  /**
   * A proposal as its reader may see it: one still pending with what confirming it would do now, or
   * why nothing can come of it any more. The request behind it stays here.
   */
  private async reviewed(
    principal: Principal,
    { proposal, input }: StoredProposal,
  ): Promise<AgentProposal> {
    if (proposal.status !== "pending") return proposal;
    const plan = this.planner(principal, proposal.tool);
    if (!plan) return { ...proposal, unavailable_reason: NOT_PERMITTED };
    const planned = await plan(input, { source: "host_grounding" });
    if (!planned.ok) return { ...proposal, unavailable_reason: reasonOf(planned.error) };
    const { change } = planned;
    return { ...proposal, change, ...(change.digest !== proposal.digest && { changed: true }) };
  }

  /** Plans writes of tool `name` as `principal`; undefined when they may not use it. */
  private planner(principal: Principal, name: string) {
    const tool = this.runtime.surface.modelToolsFor(principal).find((t) => t.name === name);
    const { propose } = tool ?? {};
    return (
      propose &&
      ((input: Record<string, unknown>, envelope: ExecutionEnvelope) =>
        propose(principal, input, { ...envelope, channel: "web" }))
    );
  }

  async deleteSession(principal: Principal, sessionId: string): Promise<boolean> {
    if (!this.store.find(principal.userId, sessionId)) return false;
    const running = this.store.runningTurn(sessionId);
    if (running !== undefined) await this.cancel(principal, running);
    return this.store.delete(principal.userId, sessionId);
  }

  /**
   * Carries out a proposal as its user, on what they saw: `expect_digest` names the change they
   * confirm, by default the one proposed, and `overrides` words it differently where it is
   * editable. It is planned once, and the plan they confirmed is the one carried out. The proposal
   * moves on before the write starts, so confirming it twice runs it once. A write that fails
   * leaves it pending again, with the reason.
   */
  executeProposal(
    principal: Principal,
    proposalId: string,
    confirmation: ProposalConfirmation = {},
    envelope: { signal?: AbortSignal } = {},
  ): Promise<AgentProposal> {
    return this.lifecycle.run(() =>
      this.runProposal(principal, proposalId, confirmation, envelope),
    );
  }

  private async runProposal(
    principal: Principal,
    proposalId: string,
    { overrides = {}, expect_digest }: ProposalConfirmation = {},
    envelope: { signal?: AbortSignal } = {},
  ): Promise<AgentProposal> {
    const { userId } = principal;
    const runEnvelope: ExecutionEnvelope = { ...envelope, channel: "web", proposalId };
    const stored = this.store.findProposal(userId, proposalId);
    const recordRefusal = async (error: unknown) => {
      if (!this.audit || !stored) return;
      await this.audit
        .auditedUnlessClaimed(
          principal,
          runEnvelope,
          { action: `tool.${stored.proposal.tool}` },
          () => Promise.reject(error),
        )
        .catch(() => {});
    };
    let found: StoredProposal;
    try {
      found = await this.proposal(principal, proposalId);
    } catch (error) {
      await recordRefusal(error);
      throw error;
    }
    const { proposal, input } = found;
    const plan = this.planner(principal, proposal.tool);
    if (!plan) {
      const error = new AgentRequestError(403, "FORBIDDEN", NOT_PERMITTED);
      await recordRefusal(error);
      throw error;
    }
    if (proposal.status !== "pending") throw proposalTaken();
    let planned = await plan(input, runEnvelope);
    if (planned.ok) {
      if (planned.change.digest !== (expect_digest ?? proposal.digest)) {
        const error = proposalChanged();
        await planned.auditFailure(runEnvelope, error.code);
        throw error;
      }
      if (Object.keys(overrides).length) {
        const reworded = planned.reword(overrides);
        if (!reworded.ok) {
          const error = invalidOverrides(reasonOf(reworded.error));
          await planned.auditFailure(runEnvelope, error.code);
          throw error;
        }
        planned = reworded;
      }
    }
    const confirmed = planned.ok
      ? {
          input: planned.input,
          title: writeHeadline(planned.change),
          digest: planned.change.digest,
        }
      : undefined;
    if (!this.store.takeProposal(userId, proposalId, "executing", confirmed)) {
      const error = proposalTaken();
      if (planned.ok && planned.accessedSources.length) {
        await planned.auditFailure(runEnvelope, error.code);
      }
      throw error;
    }
    const finish = (outcome: Parameters<AgentSessionStore["finishProposal"]>[1]) =>
      this.store.finishProposal(proposalId, outcome);
    if (!planned.ok) {
      const error = reasonOf(planned.error);
      return { ...finish({ error }).proposal, unavailable_reason: error };
    }
    try {
      const outcome = await planned.commit(runEnvelope);
      if (outcome.ok) {
        return finish({ result: identifiers(outcome.structured) }).proposal;
      }
      const error = reasonOf(outcome.error);
      return { ...finish({ error }).proposal, unavailable_reason: error };
    } catch (error) {
      finish({ error: "执行已取消" });
      throw error;
    }
  }

  /** Keeps parts of a session's answers as a board, as its user and under their permissions now. */
  async crystallizeBrief(
    principal: Principal,
    rawInput: unknown,
    envelope: ExecutionEnvelope = {},
  ): Promise<BoardView> {
    const run = async () => {
      const parsed = crystallizeBriefInput.safeParse(rawInput);
      if (!parsed.success)
        throw new AgentRequestError(400, "VALIDATION_ERROR", "看板请求格式不正确");
      const { session_id, items, ...board } = parsed.data;
      const session = this.store.find(principal.userId, session_id);
      if (!session) throw notFound("会话不存在或已删除");
      const live = await this.runtime.agentContext(principal);
      const admitted = await this.admit(principal.userId, session, live);
      const pieces = chosenPieces(admitted, items, live.publication_version);
      const created = await this.writeBoard(principal, { ...board, pieces }, envelope);
      return { value: created, audit: { target_id: created.id } };
    };
    if (!this.audit) return (await run()).value;
    return this.audit.audited(principal, envelope, { action: "board_create" }, run);
  }

  async dismissProposal(principal: Principal, proposalId: string): Promise<AgentProposal> {
    await this.proposal(principal, proposalId);
    const dismissed = this.store.takeProposal(principal.userId, proposalId, "dismissed");
    if (!dismissed) throw proposalTaken();
    return dismissed.proposal;
  }

  private async proposal(principal: Principal, proposalId: string): Promise<StoredProposal> {
    const found = this.store.findProposal(principal.userId, proposalId);
    const session = found && this.store.find(principal.userId, found.sessionId);
    if (!session) throw notFound("提案不存在或已删除");
    await this.admit(principal.userId, session, await this.runtime.agentContext(principal));
    return found;
  }

  /** Ends every turn this process runs, for the database to close after them. */
  async close(): Promise<void> {
    const runs = [...this.running.values()];
    for (const run of runs) run.stop(turnEnds.interrupted());
    await Promise.all(runs.map((run) => run.finished));
  }
}

/** A card's payload, or undefined once its reader may no longer open it; a failed read throws. */
const openCard = (live: AgentContext, runId: string) =>
  live.resolveCard(runId).then(
    ({ payload }) => payload,
    (error: unknown) => {
      if (isCardRefused(error)) return undefined;
      throw error;
    },
  );

const NOT_PERMITTED = "当前账号权限或治理策略已变更，无法执行该提案";
/** Why a write was refused, in the words of whatever refused it. */
const reasonOf = ({ message, diagnostics }: Extract<KernelToolProposal, { ok: false }>["error"]) =>
  diagnostics?.map((d) => d.message).join("；") || message;
const invalidOverrides = (message: string) =>
  new AgentRequestError(400, "VALIDATION_ERROR", message);
const proposalChanged = () =>
  new AgentRequestError(409, "CONFLICT", "状态已变化，请确认最新内容后再提交");
const proposalTaken = () =>
  new AgentRequestError(409, "CONFLICT", "该提案已处理或正在执行，请刷新后查看");

/** What a write created or changed, by id, never its content. */
const identifiers = (structured: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(structured).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && (entry[0].endsWith("_id") || entry[0] === "version"),
    ),
  );
