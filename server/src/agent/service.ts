import { agentHandoff, agentHandoffPrompt, isAttribution } from "@pa/kernel/protocol";
import { z } from "zod";
import type { KernelToolSurface } from "../kernel/tools.ts";
import type { Principal } from "../platform/principal.ts";
import type {
  AgentEvent,
  AgentProposal,
  AgentSessionRecord,
  AgentSessionView,
  AgentStreamEvent,
  AgentTurnReceipt,
} from "../protocol/agent.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import { AgentRequestError, isAccessRevoked, turnEnds } from "./errors.ts";
import type { LiveEvent } from "./live_turn.ts";
import { conversation, MENTION_KINDS, type PageContext } from "./prompt.ts";
import type { AgentModelProvider } from "./provider.ts";
import { TurnRun, type TurnRuntime } from "./runner.ts";
import { AgentSessionStore, type StoredSession } from "./store.ts";
import {
  type AgentContext,
  agentCard,
  historyOf,
  type JudgedTurn,
  judgeTurns,
  recalledEvidence,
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
  /** Where the question was asked; whatever the caller may not see of it is left out. */
  context: z
    .strictObject({
      run_id: id.optional(),
      board_id: id.optional(),
      unit_id: id.optional(),
      mentions: z
        .array(z.strictObject({ kind: z.enum(MENTION_KINDS), id }))
        .max(10)
        .optional(),
    })
    .optional(),
});

export interface KernelAgentServiceOptions {
  surface: KernelToolSurface;
  provider: AgentModelProvider;
  db: SqliteDatabase;
  agentContext: (p: Principal) => Promise<AgentContext>;
  /** The user as currently authorized. Without it a turn keeps the principal that started it. */
  resolvePrincipal?: (userId: string) => Promise<Principal>;
  maxSteps?: number;
  /** Turns that may run at once, for one user and for everyone. */
  concurrency?: { user: number; total: number };
  leaseMs?: number;
  heartbeatMs?: number;
  now?: () => Date;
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
  private readonly runtime: TurnRuntime;
  private readonly store: AgentSessionStore;
  private readonly resolvePrincipal: KernelAgentServiceOptions["resolvePrincipal"];
  private readonly concurrency: { user: number; total: number };
  private readonly running = new Map<number, TurnRun>();

  constructor(options: KernelAgentServiceOptions) {
    this.store = new AgentSessionStore(options.db, options.now);
    this.runtime = {
      surface: options.surface,
      provider: options.provider,
      store: this.store,
      agentContext: options.agentContext,
      maxSteps: options.maxSteps ?? DEFAULT_AGENT_MAX_STEPS,
      leaseMs: options.leaseMs ?? LEASE_MS,
      heartbeatMs: options.heartbeatMs ?? HEARTBEAT_MS,
    };
    this.resolvePrincipal = options.resolvePrincipal;
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  }

  /** Starts the turn that answers a question and returns without waiting for it. */
  async start(principal: Principal, rawInput: unknown): Promise<AgentTurnReceipt> {
    return (await this.launch(principal, rawInput)).receipt;
  }

  private async launch(principal: Principal, rawInput: unknown) {
    const parsed = agentTurnInput.safeParse(rawInput);
    if (!parsed.success) throw new AgentRequestError(400, "VALIDATION_ERROR", "对话请求格式不正确");
    const { session_id, message, handoff, context = {}, idempotency_key } = parsed.data;
    const { userId } = principal;
    this.reclaim();
    const repeated = idempotency_key && this.store.startedBy(userId, idempotency_key, session_id);
    if (repeated) return { receipt: repeated };

    const session = session_id ? this.store.find(userId, session_id) : undefined;
    if (session_id && !session) throw notFound("会话不存在或已删除");
    const live = await this.runtime.agentContext(principal);
    let prompt = message;
    if (handoff) {
      const card = await agentCard(live, handoff.run_id);
      if (card.unavailable || isAttribution(card.payload))
        throw new AgentRequestError(409, "HANDOFF_UNAVAILABLE", "卡片不可用，请重新运行分析");
      prompt += `\n\n${agentHandoffPrompt(agentHandoff(card.payload))}`;
    }
    const viewed = context.run_id ? await agentCard(live, context.run_id) : undefined;
    const page: PageContext = {
      ...context,
      ...(viewed?.unavailable === false && {
        card: { run_id: viewed.run_id, title: viewed.payload.title },
      }),
    };
    const turns = session ? await judgeTurns(this.store, userId, session, live) : [];
    const { messages, ids } = conversation(historyOf(turns), prompt);
    const recalled = turns.filter((t) => ids.includes(t.turn.id));

    const viewerJson = JSON.stringify(live.viewer);
    const { receipt, started } = this.store.begin({
      userId,
      title: sessionTitle(message),
      sessionId: session_id,
      message,
      viewerJson,
      contextTurnIds: ids,
      cardIds: [handoff?.run_id, page.card?.run_id].filter((card) => card !== undefined),
      idempotencyKey: idempotency_key,
      leaseMs: this.runtime.leaseMs,
      limits: this.concurrency,
    });
    if (!started) return { receipt };
    const run = new TurnRun(this.runtime, {
      turnId: receipt.turn_id,
      userId,
      principal: () => this.current(principal),
      viewerJson,
      history: messages,
      evidence: new Map(
        recalled.flatMap(({ turn }) =>
          turn.references.flatMap((r) => (r.evidence_id ? [[r.evidence_id, r.card_id]] : [])),
        ),
      ),
      page,
      proposals: recalled.flatMap((t) => t.proposals),
      recalled: recalledEvidence(recalled, live),
    });
    this.running.set(receipt.turn_id, run);
    void run.finished.then(() => this.running.delete(receipt.turn_id));
    return { receipt, run };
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
    this.reclaim();
    return this.followed(principal, this.receipt(principal, turnId), afterSeq, signal);
  }

  private async *followed(
    principal: Principal,
    { session_id, turn_id }: AgentTurnReceipt,
    afterSeq: number,
    signal?: AbortSignal,
  ): AsyncGenerator<AgentStreamEvent> {
    const run = this.running.get(turn_id);
    if (run) yield* this.delivered(principal, run, afterSeq, signal);
    if (signal?.aborted) return;
    let reader: Principal;
    try {
      reader = await this.current(principal);
    } catch (error) {
      if (isAccessRevoked(error)) return;
      throw error;
    }
    const live = await this.runtime.agentContext(reader);
    const turns = await this.judged(reader, session_id, live);
    const judged = turns.find((t) => t.turn.id === turn_id);
    if (!judged) return;
    yield { type: "snapshot", turn: turnView(judged, live, judged === turns.at(-1)) };
    if (judged.turn.status !== "running") yield doneEvent(session_id, judged);
  }

  /** The events of a running turn, its cards resolved for the reader as they go out. */
  private async *delivered(
    principal: Principal,
    run: TurnRun,
    afterSeq: number,
    signal?: AbortSignal,
  ): AsyncGenerator<AgentStreamEvent> {
    let reader: Principal;
    try {
      reader = await this.current(principal);
    } catch (error) {
      if (isAccessRevoked(error)) return;
      throw error;
    }
    const { covers } = await this.runtime.agentContext(reader);
    if (!covers(run.viewerJson)) return;
    for await (const { seq, event } of run.live.follow(afterSeq, signal)) {
      const shown = await this.shown(principal, event);
      if (shown) yield { ...shown, seq };
    }
  }

  private async shown(principal: Principal, event: LiveEvent): Promise<AgentEvent | undefined> {
    if (event.type !== "card" && event.type !== "exhibit") return event;
    let live: AgentContext;
    try {
      live = await this.runtime.agentContext(await this.current(principal));
    } catch (error) {
      if (!isAccessRevoked(error)) throw error;
      return event.type === "exhibit"
        ? {
            type: "exhibit",
            evidence_id: event.evidence_id,
            card: {
              run_id: event.run_id,
              unavailable: true,
              reason: "无法在当前权限与治理策略下验证该卡片，请重新运行分析",
            },
          }
        : undefined;
    }
    const card = await agentCard(live, event.run_id);
    if (event.type === "exhibit") return { type: "exhibit", evidence_id: event.evidence_id, card };
    return card.unavailable
      ? undefined
      : { type: "card", run_id: card.run_id, payload: card.payload };
  }

  /**
   * Starts a turn and streams it in one request, which owns the turn: aborting `signal` or leaving
   * stops it. Every outcome, refusals included, arrives as events ending in `done`.
   */
  async *respond(
    principal: Principal,
    rawInput: unknown,
    signal?: AbortSignal,
  ): AsyncGenerator<AgentEvent> {
    let launched: Awaited<ReturnType<KernelAgentService["launch"]>>;
    try {
      launched = await this.launch(principal, rawInput);
    } catch (error) {
      if (!(error instanceof AgentRequestError)) throw error;
      yield { type: "error", code: error.code, message: error.message };
      yield { type: "done", run_ids: [] };
      return;
    }
    const { receipt, run } = launched;
    const { session_id, title, turn_id } = receipt;
    const stop = () => run?.stop(turnEnds.cancelled());
    signal?.addEventListener("abort", stop, { once: true });
    if (signal?.aborted) stop();
    try {
      yield { type: "session", session_id, title };
      if (run) yield* singleText(this.delivered(principal, run, 0));
    } finally {
      signal?.removeEventListener("abort", stop);
      stop();
      await run?.finished;
    }
    const turn = this.store.turns(principal.userId, session_id).find((t) => t.id === turn_id);
    yield { type: "done", session_id, run_ids: turn?.references.map((r) => r.card_id) ?? [] };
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

  private async judged(
    principal: Principal,
    sessionId: string,
    live: AgentContext,
  ): Promise<JudgedTurn[]> {
    const session: StoredSession | undefined = this.store.find(principal.userId, sessionId);
    return session ? judgeTurns(this.store, principal.userId, session, live) : [];
  }

  /** Reopens a session, re-rendering every referenced card and redacting tainted history. */
  async getSession(principal: Principal, sessionId: string): Promise<AgentSessionView | undefined> {
    this.reclaim();
    const session = this.store.find(principal.userId, sessionId);
    if (!session) return undefined;
    const { viewer_json: _, ...record } = session;
    const live = await this.runtime.agentContext(principal);
    const turns = await judgeTurns(this.store, principal.userId, session, live);
    return { ...record, turns: turns.map((t) => turnView(t, live, t === turns.at(-1))) };
  }

  async deleteSession(principal: Principal, sessionId: string): Promise<boolean> {
    if (!this.store.find(principal.userId, sessionId)) return false;
    const running = this.store.runningTurn(sessionId);
    if (running !== undefined) await this.cancel(principal, running);
    return this.store.delete(principal.userId, sessionId);
  }

  /**
   * Carries out a proposal as its user, who may revise its input. The proposal moves on before the
   * write starts, so confirming it twice runs it once. A write that fails leaves it pending again,
   * with the reason.
   */
  async executeProposal(
    principal: Principal,
    proposalId: string,
    overrides?: Readonly<Record<string, unknown>>,
    envelope: { signal?: AbortSignal } = {},
  ): Promise<AgentProposal> {
    const { userId } = principal;
    const { proposal, sessionId } = this.proposal(principal, proposalId);
    const live = await this.runtime.agentContext(principal);
    const turn = (await this.judged(principal, sessionId, live)).find(
      (t) => t.turn.id === proposal.turn_id,
    );
    const tool = this.runtime.surface
      .modelToolsFor(principal)
      .find((t) => t.name === proposal.tool);
    if (!turn?.clean || !tool)
      throw new AgentRequestError(403, "FORBIDDEN", "当前账号权限或治理策略已变更，无法执行该提案");
    const input = { ...proposal.input, ...overrides };
    if (tool.classifyEffect(input) !== proposal.effect)
      throw new AgentRequestError(400, "VALIDATION_ERROR", "修改后的操作与原提案的影响不一致");
    const web = () => ({ ...envelope, channel: "web" as const, proposalId });
    const described = overrides && (await tool.propose(principal, input, web()));
    if (described && !described.ok)
      throw new AgentRequestError(400, "VALIDATION_ERROR", described.error.message);
    const revised = described && { input, title: described.title, preview: described.details };
    if (!this.store.takeProposal(userId, proposalId, "executing", revised)) throw proposalTaken();
    try {
      const outcome = await tool.execute(principal, input, web());
      return this.store.finishProposal(
        proposalId,
        outcome.ok ? { result: identifiers(outcome.structured) } : { error: outcome.error.message },
      );
    } catch (error) {
      this.store.finishProposal(proposalId, { error: "执行已取消" });
      throw error;
    }
  }

  dismissProposal(principal: Principal, proposalId: string): AgentProposal {
    this.proposal(principal, proposalId);
    const dismissed = this.store.takeProposal(principal.userId, proposalId, "dismissed");
    if (!dismissed) throw proposalTaken();
    return dismissed;
  }

  private proposal(principal: Principal, proposalId: string) {
    const found = this.store.findProposal(principal.userId, proposalId);
    if (!found) throw notFound("提案不存在或已删除");
    return found;
  }

  /** Ends every turn this process runs, for the database to close after them. */
  async close(): Promise<void> {
    const runs = [...this.running.values()];
    for (const run of runs) run.stop(turnEnds.interrupted());
    await Promise.all(runs.map((run) => run.finished));
  }
}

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

const doneEvent = (session_id: string, { clean, turn }: JudgedTurn): AgentEvent => ({
  type: "done",
  session_id,
  run_ids: clean ? turn.references.map((r) => r.card_id) : [],
});

/** The events of a turn for a reader that shows one text and a list of cards per turn. */
async function* singleText(events: AsyncIterable<AgentStreamEvent>): AsyncGenerator<AgentEvent> {
  const cards = new Set<string>();
  let written = false;
  let parted = false;
  for await (const { seq: _, ...event } of events) {
    if (event.type === "step_classified") parted = written;
    else if (event.type === "text_delta") {
      if (parted) yield { type: "text_delta", delta: "\n\n" };
      written = true;
      parted = false;
      yield event;
    } else if (event.type === "card") {
      cards.add(event.run_id);
      yield event;
    } else if (event.type === "exhibit" && !event.card.unavailable) {
      // A card the model showed after having queried it for itself.
      const { run_id, payload } = event.card;
      if (!cards.has(run_id)) yield { type: "card", run_id, payload };
    } else if (event.type === "tool_status" || event.type === "error") yield event;
  }
}
