import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { KernelTool, KernelToolSurface } from "../kernel/tools.ts";
import type { Principal } from "../platform/principal.ts";
import {
  type AgentProposal,
  type Clarification,
  type TraceStep,
  writeHeadline,
  isWorkingCopy,
} from "../protocol/agent.ts";
import {
  type ContextLimits,
  type Directory,
  fold,
  HOST_CATALOG,
  HOST_NOTE,
  type PageContext,
  prepareQuestion,
  type TurnMessages,
  weigh,
} from "./context.ts";
import { isAccessRevoked, TurnEnd, turnEnds } from "./errors.ts";
import { ASK_USER, parseClarification, toolArguments } from "./host_tools.ts";
import { LiveTurn } from "./live_turn.ts";
import {
  AgentProviderError,
  type AgentModelProvider,
  type ProviderMessage,
  type ProviderTool,
  type ProviderToolCall,
} from "./provider.ts";
import type { AgentSessionStore } from "./store.ts";
import { type AgentContext, turnCard } from "./transcript.ts";

/** What every turn of the service runs with. */
export interface TurnRuntime {
  surface: KernelToolSurface;
  provider: AgentModelProvider;
  store: AgentSessionStore;
  agentContext: (p: Principal) => Promise<AgentContext>;
  maxSteps: number;
  limits: ContextLimits;
  /** How long a turn outlives its last heartbeat, and how often it beats. */
  leaseMs: number;
  heartbeatMs: number;
}

interface TurnTask {
  turnId: number;
  userId: string;
  /** The user as currently authorized; rejects once the account may not act at all. */
  principal: () => Promise<Principal>;
  /** The grant the session is recorded under. */
  grantJson: string;
  /** The turns before the question, and their size in tokens. */
  history: readonly TurnMessages[];
  tokens: number;
  /** The publication the model last knew to be current, if any turn recorded one. */
  publication: string | undefined;
  questionId: number;
  prompt: string;
  page: PageContext;
  directEdit?: {
    board_id: string;
    revision: number;
    apply: (id: string, digest: string, signal: AbortSignal) => Promise<AgentProposal>;
  };
  /** Proposals the model does not know the state of. */
  proposals: readonly AgentProposal[];
}

/** Tool schema exactly as the MCP transport advertises it, so both agents see the same contract. */
function providerTool(tool: KernelTool): ProviderTool {
  const { $schema: _, ...parameters } = z.toJSONSchema(tool.inputSchema, {
    io: "input",
    target: "draft-2020-12",
    unrepresentable: "any",
  });
  return { name: tool.name, description: tool.description, parameters };
}

const unavailableTool = (name: string, appTools: readonly KernelTool[]) => ({
  code: "TOOL_UNAVAILABLE",
  disposition: "stop_and_explain",
  message: `工具 ${name} 不对智能体开放`,
  next_action:
    name === "inspect_records"
      ? "实名明细不能直接进入对话；要向用户展示名单，请用 query 保留原人群条件并传 present: {records:true,kind:'people'}。"
      : name === "export_csv"
        ? "export_csv 仅供卡片界面内部调用；请引导用户直接在结果卡片中导出 CSV，不要重复调用该工具。"
        : (appTools.find((t) => t.name === name)?.alternative ??
          "只能使用当前工具清单中已开放的工具，不要调用未开放工具；用户要看名单时在 query 中传 present: {records:true,kind:'people'}。"),
});

/**
 * One assistant turn, from its question to its answer. It starts on construction and belongs to no
 * request: whoever wants to see it follows `live`. It drives the same model-visible tools, with the
 * same instructions, as any external MCP agent; a call that would write becomes a proposal, and
 * app-only tools and card payloads never reach the model.
 */
export class TurnRun {
  readonly live = new LiveTurn();
  /** Settles, and never rejects, once the turn's outcome is stored and `live` has ended. */
  readonly finished: Promise<void>;

  /** Everything the session holds was gathered under this grant. */
  private grantJson: string;
  private readonly runtime: TurnRuntime;
  private readonly task: TurnTask;
  private readonly controller = new AbortController();
  private readonly trace: TraceStep[] = [];
  private readonly question: TurnMessages;
  private readonly answered: TurnMessages;
  /** The conversation so far as the model reads it, without its instructions. */
  private readonly turns: readonly TurnMessages[];
  private tokens: number;
  /** What storage keeps of a message whose own text must not outlive the turn. */
  private readonly standIns = new WeakMap<ProviderMessage, ProviderMessage>();
  /** The publication this turn began on, once the question has been put to the model. */
  private publication: string | undefined;
  private proposed = false;
  private asking: Clarification | undefined;
  /** The current step's text. */
  private text = "";

  constructor(runtime: TurnRuntime, task: TurnTask) {
    this.runtime = runtime;
    this.task = task;
    this.grantJson = task.grantJson;
    this.tokens = task.tokens;
    this.question = { turnId: task.questionId, messages: [] };
    this.answered = { turnId: task.turnId, messages: [] };
    this.turns = [...task.history, this.question, this.answered];
    this.finished = this.run().catch(() => {});
  }

  /** Stops the turn, which keeps what it has produced; does nothing once it has ended. */
  stop(reason: TurnEnd): void {
    this.controller.abort(reason);
  }

  private get signal(): AbortSignal {
    return this.controller.signal;
  }

  private async run(): Promise<void> {
    const { heartbeatMs } = this.runtime;
    const heartbeat = setInterval(() => this.beat(), heartbeatMs);
    heartbeat.unref();
    try {
      this.live.publish({ type: "turn_state", turn_id: this.task.turnId, status: "running" });
      let end: TurnEnd | undefined;
      try {
        await this.answer();
      } catch (error) {
        end = this.endOf(error);
      }
      this.conclude(end);
    } finally {
      clearInterval(heartbeat);
      this.live.end();
    }
  }

  /** A missed beat is made up by the next one: the lease outlasts several. */
  private beat(): void {
    try {
      this.renew();
    } catch (error) {
      if (error instanceof TurnEnd) this.stop(error);
    }
  }

  private renew(): void {
    // The turn was ended elsewhere: stopped, reclaimed or deleted. Its stored outcome stands.
    if (!this.runtime.store.renew(this.task.turnId, this.runtime.leaseMs))
      throw turnEnds.cancelled();
  }

  private endOf(error: unknown): TurnEnd {
    const cause = this.signal.aborted ? this.signal.reason : error;
    if (cause instanceof TurnEnd) return cause;
    return cause instanceof AgentProviderError
      ? new TurnEnd("failed", cause.code, cause.message)
      : new TurnEnd("failed", "AGENT_ERROR", "回答时出错了");
  }

  private async answer(): Promise<void> {
    const { surface, maxSteps } = this.runtime;
    for (let step = 1; step <= maxSteps; step++) {
      const { principal, live } = await this.authorize();
      const tools = new Map(surface.modelToolsFor(principal).map((t) => [t.name, t]));
      if (step === 1) await this.open(principal, live, tools.get("catalog"));
      // The last step can only answer from what has been gathered.
      const closing = step === maxSteps;
      const calls = await this.stream([...tools.values()].map(providerTool), closing);
      if (calls.length === 0) {
        if (!this.text.trim() && !this.proposed) throw turnEnds.emptyReply();
        return;
      }
      if (closing) throw turnEnds.stepLimit(maxSteps);
      this.append(this.answered, { role: "assistant", content: this.text, tool_calls: calls });
      this.fileNarration();
      for (const call of calls) {
        this.signal.throwIfAborted();
        const { content, persisted } = await this.call(
          principal,
          tools.get(call.name),
          call,
          calls.length === 1,
        );
        const reply = { role: "tool" as const, tool_call_id: call.id, content };
        if (persisted !== undefined) this.standIns.set(reply, { ...reply, content: persisted });
        this.append(this.answered, reply);
        this.save();
      }
      if (this.asking) return;
    }
  }

  private append(turn: TurnMessages, ...messages: ProviderMessage[]): void {
    turn.messages.push(...messages);
    this.tokens += weigh(messages);
  }

  /**
   * Re-reads the user before each step. A user who no longer covers what the session already holds
   * ends it, so nothing gathered under wider permissions reaches a prompt under narrower ones.
   */
  private async authorize(): Promise<{ principal: Principal; live: AgentContext }> {
    this.signal.throwIfAborted();
    this.renew();
    let principal: Principal;
    try {
      principal = await this.task.principal();
    } catch (error) {
      if (isAccessRevoked(error)) throw turnEnds.permissionChanged();
      throw error;
    }
    const live = await this.runtime.agentContext(principal);
    if (!live.covers(this.grantJson)) throw turnEnds.permissionChanged();
    const grantJson = JSON.stringify(live.grant);
    if (grantJson !== this.grantJson) {
      this.runtime.store.widen(this.task.turnId, grantJson);
      this.grantJson = grantJson;
    }
    this.signal.throwIfAborted();
    return { principal, live };
  }

  /**
   * Puts the question to the model. The host reads the directory in its place to head a new
   * session, and again whenever the page or a mention has to be checked against it.
   */
  private async open(
    principal: Principal,
    { publication_version, metricAt }: AgentContext,
    catalog?: KernelTool,
  ): Promise<void> {
    const { history, prompt, page, proposals } = this.task;
    const first = history.length === 0;
    const outcome =
      first || page.board_id || page.unit_id || page.mentions?.length
        ? await catalog?.execute(
            principal,
            {},
            { signal: this.signal, channel: "agent", source: "host_grounding" },
          )
        : undefined;
    const directory: Directory = outcome?.ok ? outcome.structured : {};
    // The directory a session opened with stays as it was; a later publication is told once.
    const known = this.task.publication;
    const { content, attachments } = prepareQuestion(
      prompt,
      { directory, metricAt },
      page,
      proposals,
      known !== undefined && known !== publication_version ? publication_version : undefined,
    );
    this.append(this.question, { role: "user", content });
    this.runtime.store.saveQuestion(this.question.turnId, this.question.messages, attachments);
    this.publication = publication_version;
    // Placed after the opening question so every provider sees `user` first, just like an external agent.
    if (first && outcome?.ok) {
      this.append(
        this.answered,
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: HOST_CATALOG, name: "catalog", arguments: "{}" }],
        },
        { role: "tool", tool_call_id: HOST_CATALOG, content: outcome.text },
      );
    }
    this.save();
  }

  /** Streams one step of the model into `text`, and returns the calls it asks for. */
  private async stream(tools: ProviderTool[], closing: boolean): Promise<ProviderToolCall[]> {
    this.text = "";
    this.fold();
    const calls: ProviderToolCall[] = [];
    let truncated = false;
    const request = {
      messages: [
        {
          role: "system" as const,
          content: `${this.runtime.surface.instructions}\n\n${HOST_NOTE}`,
        },
        ...this.turns.flatMap((turn) => turn.messages),
        ...(closing
          ? [
              {
                role: "user" as const,
                content:
                  "已达到本轮工具调用步数上限，请直接基于已有工具结果总结回答并说明尚未完成的部分，不要再调用工具。",
              },
            ]
          : []),
      ],
      tools: [...tools, ASK_USER],
      toolChoice: closing ? ("none" as const) : ("auto" as const),
    };
    for await (const event of this.runtime.provider.streamTurn(request, this.signal)) {
      if (event.type === "text_delta") {
        this.text += event.delta;
        this.live.publish(event);
      } else if (event.type === "tool_call") calls.push(event.call);
      else if (event.type === "usage") this.tokens = event.inputTokens;
      else truncated = true;
    }
    this.signal.throwIfAborted();
    if (truncated) throw turnEnds.truncatedReply();
    return calls;
  }

  /**
   * Keeps the conversation within the model's reach; what it folds stays folded. One that folding
   * cannot bring there ends the turn before the model is asked.
   */
  private fold(): void {
    const { limits } = this.runtime;
    const { tokens, changed } = fold(this.turns, this.tokens, limits);
    this.tokens = tokens;
    for (const { turnId, messages } of changed)
      this.runtime.store.saveMessages(turnId, this.stored(messages));
    if (tokens > limits.max) throw turnEnds.contextOverflow();
  }

  /** Text beside tool calls says what the model is doing, not what it concludes. */
  private fileNarration(): void {
    const text = this.text.trim();
    if (text) this.trace.push({ kind: "narration", text });
    this.text = "";
    this.live.publish({ type: "narration" });
    this.save();
  }

  /** Runs one tool call and returns what the model reads of it, and what storage keeps of that. */
  private async call(
    principal: Principal,
    tool: KernelTool | undefined,
    { id: call_id, name, arguments: raw }: ProviderToolCall,
    alone: boolean,
  ): Promise<Pick<CallResult, "content" | "persisted">> {
    const input = toolArguments(raw);
    if (name === ASK_USER.name) return { content: this.clarify(input, alone) };
    const step = { call_id, tool: name, title: tool?.title ?? name };
    this.live.publish({ type: "tool_status", ...step, status: "running" });
    const started = performance.now();
    const { status, content, persisted, proposal_id, announce }: CallResult = !tool
      ? {
          status: "failed",
          content: JSON.stringify(unavailableTool(name, this.runtime.surface.appTools)),
        }
      : tool.propose && tool.classifyEffect(input) !== "read"
        ? await this.propose(principal, tool.name, tool.propose, input)
        : await this.read(principal, tool, input);
    const duration_ms = Math.max(0, Math.round(performance.now() - started));
    this.trace.push({
      kind: "tool",
      ...step,
      status,
      duration_ms,
      ...(proposal_id && { proposal_id }),
    });
    this.live.publish({ type: "tool_status", ...step, status, duration_ms });
    announce?.();
    return { content, persisted };
  }

  private async read(principal: Principal, tool: KernelTool, input: unknown): Promise<CallResult> {
    const { store } = this.runtime;
    const { turnId, userId } = this.task;
    const outcome = await tool.execute(principal, input, {
      signal: this.signal,
      channel: "agent",
    });
    if (!outcome.ok) {
      if (typeof outcome.error.run_id === "string") {
        store.retain(userId, turnId, outcome.error.run_id, false);
      }
      return { status: "failed", content: JSON.stringify(outcome.error) };
    }
    for (const cardId of outcome.referencedRuns ?? []) store.retain(userId, turnId, cardId);
    const { run_id } = outcome.structured;
    const { card } = outcome;
    const records =
      tool.card && typeof run_id === "string"
        ? store.retain(userId, turnId, run_id, card?.records ?? !!card)
        : undefined;
    return {
      status: "succeeded",
      content: outcome.text,
      persisted: outcome.persistedText,
      ...(card && {
        announce: () => this.live.publish({ type: "card_ref", ...turnCard(card.payload, records) }),
      }),
    };
  }

  /** Only the sender can pre-confirm a revision. Inspect the resolved effects, never raw arguments. */
  private async propose(
    principal: Principal,
    tool: string,
    plan: NonNullable<KernelTool["propose"]>,
    submitted: unknown,
  ): Promise<CallResult> {
    const planned = await plan(principal, submitted, { signal: this.signal, channel: "agent" });
    if (!planned.ok) return { status: "failed", content: JSON.stringify(planned.error) };
    const { change, input } = planned;
    const { proposal } = this.runtime.store.addProposal(this.task.userId, this.task.turnId, {
      id: randomUUID(),
      tool,
      effect: change.effect,
      title: writeHeadline(change),
      input,
      digest: change.digest,
    });
    const proposal_id = proposal.id;
    this.proposed = true;
    const edit = this.task.directEdit;
    if (
      edit &&
      change.kind === "board.write" &&
      (change.mode === "edit_text" || change.mode === "revise") &&
      change.board_id === edit.board_id &&
      change.revision === edit.revision &&
      isWorkingCopy(change) &&
      !change.replacements?.some(({ after }) => !after.view_id || after.run_id)
    ) {
      const result = await edit.apply(proposal_id, change.digest, this.signal);
      const applied = result.status === "executed";
      // Only our own successful commit can move the authorized version forward.
      if (applied) edit.revision++;
      return {
        status: applied ? "succeeded" : "failed",
        proposal_id,
        content: JSON.stringify({
          ok: applied,
          proposal_id,
          status: applied ? "executed" : "not_applied",
          message: applied
            ? "已直接写入原件，请简要说明实际改动，无需再请用户确认。"
            : "未能写入原件，请向用户说明原因，不要重复提交。",
          ...(applied ? { result: result.result } : { reason: result.unavailable_reason }),
        }),
        announce: () => this.live.publish({ type: "proposal", proposal: result }),
      };
    }
    return {
      status: "succeeded",
      content: JSON.stringify({
        ok: true,
        proposal_created: true,
        proposal_id,
        status: "pending_user_confirmation",
        message:
          "已生成待确认提案，尚未执行，界面会提供确认入口；请简要说明改动内容与影响，不要让用户文字回复确认，也不要重复提交。",
      }),
      proposal_id,
      announce: () => this.live.publish({ type: "proposal", proposal: { ...proposal, change } }),
    };
  }

  /** Accepts a question for the user, which ends the turn, or tells the model why it cannot. */
  private clarify(input: unknown, alone: boolean): string {
    if (!alone)
      return JSON.stringify({
        ok: false,
        message:
          "`ask_user` 不能与其他工具同时调用；请先完成当前工具查询并读取结果，再决定是否单独调用 `ask_user`。",
      });
    const parsed = parseClarification(input);
    if (!parsed.ok) return JSON.stringify(parsed);
    this.asking = parsed.clarification;
    return "已向用户发出澄清问题，等待用户选择后继续。";
  }

  /** `messages` as they may be written to the database. */
  private stored(messages: readonly ProviderMessage[]): ProviderMessage[] {
    return messages.map((message) => this.standIns.get(message) ?? message);
  }

  private save(): void {
    this.runtime.store.saveProgress(this.task.turnId, {
      trace: this.trace,
      content: this.text.trim() && this.text,
      messages: this.stored(this.answered.messages),
      contextTokens: this.tokens,
      publicationVersion: this.publication,
    });
  }

  /** Stores how the turn ended before anyone is told. */
  private conclude(end: TurnEnd | undefined): void {
    const { store } = this.runtime;
    const { turnId, userId } = this.task;
    if (this.text.trim()) this.append(this.answered, { role: "assistant", content: this.text });
    this.save();
    const error = end && { code: end.code, message: end.message };
    const status = end?.status ?? "completed";
    const settled = store.settle(turnId, status, error);

    if (this.asking) this.live.publish({ type: "clarification", ...this.asking });
    if (error && settled) this.live.publish({ type: "error", ...error });
    this.live.publish({
      type: "turn_state",
      turn_id: turnId,
      status: (!settled && store.receipt(userId, turnId)?.status) || status,
    });
  }
}

interface CallResult {
  status: "succeeded" | "failed";
  content: string;
  /** What storage keeps instead of `content`, when the tool says so. */
  persisted?: string;
  proposal_id?: string;
  /** Tells the readers what the call added to the turn, after its status. */
  announce?: () => void;
}
