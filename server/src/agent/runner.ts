import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { KernelTool, KernelToolSurface } from "../kernel/tools.ts";
import type { Principal } from "../platform/principal.ts";
import type { AgentProposal, TraceStep } from "../protocol/agent.ts";
import { type Brief, composeBrief, MarkerFilter, shownBlocks } from "./brief.ts";
import { isAccessRevoked, TurnEnd, turnEnds } from "./errors.ts";
import { ASK_USER, type Clarification, parseClarification } from "./host_tools.ts";
import { LiveTurn } from "./live_turn.ts";
import {
  callerBlock,
  type Directory,
  grounded,
  type PageContext,
  workspaceBlock,
} from "./prompt.ts";
import {
  AgentProviderError,
  type AgentModelProvider,
  type ProviderMessage,
  type ProviderRequest,
  type ProviderTool,
  type ProviderToolCall,
} from "./provider.ts";
import type { AgentSessionStore } from "./store.ts";
import type { AgentContext } from "./transcript.ts";

/** What every turn of the service runs with. */
export interface TurnRuntime {
  surface: KernelToolSurface;
  provider: AgentModelProvider;
  store: AgentSessionStore;
  agentContext: (p: Principal) => Promise<AgentContext>;
  maxSteps: number;
  /** How long a turn outlives its last heartbeat, and how often it beats. */
  leaseMs: number;
  heartbeatMs: number;
}

interface TurnTask {
  turnId: number;
  userId: string;
  /** The user as currently authorized; rejects once the account may not act at all. */
  principal: () => Promise<Principal>;
  /** The viewer the turn was recorded under. */
  viewerJson: string;
  /** The session so far, ending with the question. */
  history: readonly ProviderMessage[];
  /** The cards of that history by evidence id, which the answer may cite again. */
  evidence: ReadonlyMap<string, string>;
  page: PageContext;
  proposals: readonly AgentProposal[];
  /** Figures of the cards shown last, as the user may see them now. */
  recalled: readonly string[];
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

/** Malformed JSON is passed through so the membrane reports it as its own validation error. */
function toolArguments(raw: string): unknown {
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const unavailableTool = (name: string) => ({
  code: "TOOL_UNAVAILABLE",
  disposition: "stop_and_explain",
  message: `工具 ${name} 不对智能体开放`,
  next_action: "只调用工具清单中的工具；逐人记录只能由用户在授权卡片内下钻查看。",
});

/**
 * One assistant turn, from its question to its brief. It starts on construction and belongs to no
 * request: whoever wants to see it follows `live`. It drives the same model-visible tools, with the
 * same instructions, as any external MCP agent; a call that would write becomes a proposal, and
 * app-only tools and card payloads never reach the model.
 */
export class TurnRun {
  readonly live = new LiveTurn();
  /** Settles, and never rejects, once the turn's outcome is stored and `live` has ended. */
  readonly finished: Promise<void>;
  /** Everything the turn holds was visible to this viewer. */
  viewerJson: string;

  private readonly runtime: TurnRuntime;
  private readonly task: TurnTask;
  private readonly controller = new AbortController();
  private readonly trace: TraceStep[] = [];
  private readonly evidence: Map<string, string>;
  private readonly proposals: string[] = [];
  private clarification: Clarification | undefined;
  /** The last card a query showed, which stands in when the brief cites none. */
  private lastShown: string | undefined;
  /** The current step's text, evidence markers included. */
  private text = "";

  constructor(runtime: TurnRuntime, task: TurnTask) {
    this.runtime = runtime;
    this.task = task;
    this.viewerJson = task.viewerJson;
    this.evidence = new Map(task.evidence);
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
      : new TurnEnd("failed", "AGENT_ERROR", "智能体运行失败，请稍后重试");
  }

  private async answer(): Promise<void> {
    const { surface, maxSteps } = this.runtime;
    const messages: ProviderMessage[] = [];
    for (let step = 1; step <= maxSteps; step++) {
      const principal = await this.authorize();
      const tools = new Map(surface.modelToolsFor(principal).map((t) => [t.name, t]));
      if (step === 1) messages.push(...(await this.opening(principal, tools.get("catalog"))));
      // Without tools the last step can only answer from the evidence already gathered.
      const closing = step === maxSteps;
      const calls = await this.stream({
        messages,
        tools: closing ? [] : [...[...tools.values()].map(providerTool), ASK_USER],
      });
      if (calls.length === 0) {
        if (!this.text.trim() && this.proposals.length === 0) throw turnEnds.emptyReply();
        return;
      }
      if (closing) throw turnEnds.stepLimit(maxSteps);
      messages.push({ role: "assistant", content: this.text, tool_calls: calls });
      this.fileNarration();
      for (const call of calls) {
        this.signal.throwIfAborted();
        const content = await this.call(principal, tools.get(call.name), call, calls.length === 1);
        if (this.clarification) return;
        messages.push({ role: "tool", tool_call_id: call.id, content });
        this.save();
      }
    }
  }

  /**
   * Re-reads the user before each step. A user who no longer covers what the turn already holds
   * ends it, so nothing gathered under wider permissions reaches a prompt under narrower ones.
   */
  private async authorize(): Promise<Principal> {
    this.signal.throwIfAborted();
    this.renew();
    let principal: Principal;
    try {
      principal = await this.task.principal();
    } catch (error) {
      if (isAccessRevoked(error)) throw turnEnds.permissionChanged();
      throw error;
    }
    const { covers, viewer } = await this.runtime.agentContext(principal);
    if (!covers(this.viewerJson)) throw turnEnds.permissionChanged();
    const viewerJson = JSON.stringify(viewer);
    if (viewerJson !== this.viewerJson) {
      this.runtime.store.widen(this.task.turnId, viewerJson);
      this.viewerJson = viewerJson;
    }
    this.signal.throwIfAborted();
    return principal;
  }

  /** The conversation, headed by what the host looked up in the model's place. */
  private async opening(principal: Principal, catalog?: KernelTool): Promise<ProviderMessage[]> {
    const { history, page, proposals, recalled } = this.task;
    const outcome = await catalog?.execute(
      principal,
      {},
      { signal: this.signal, channel: "agent", source: "host_grounding" },
    );
    const directory: Directory | undefined = outcome?.ok ? outcome.structured : undefined;
    return [
      { role: "system", content: this.runtime.surface.instructions },
      ...grounded(
        history,
        workspaceBlock(directory),
        callerBlock(directory, page, proposals, recalled),
      ),
    ];
  }

  /** Streams one step of the model into `text` and the trace, and returns the calls it asks for. */
  private async stream(request: ProviderRequest): Promise<ProviderToolCall[]> {
    this.text = "";
    const markers = new MarkerFilter();
    const calls: ProviderToolCall[] = [];
    let reasoning = "";
    let truncated = false;
    const show = (delta: string) => delta && this.live.publish({ type: "text_delta", delta });
    try {
      for await (const event of this.runtime.provider.streamTurn(request, this.signal)) {
        if (event.type === "text_delta") {
          this.text += event.delta;
          show(markers.push(event.delta));
        } else if (event.type === "reasoning_delta") {
          reasoning += event.delta;
          this.live.publish(event);
        } else if (event.type === "tool_call") calls.push(event.call);
        else truncated = true;
      }
    } finally {
      if (reasoning.trim()) this.trace.push({ kind: "reasoning", text: reasoning });
    }
    show(markers.flush());
    this.signal.throwIfAborted();
    if (truncated) throw turnEnds.truncatedReply();
    return calls;
  }

  /** Text beside tool calls says what the model is doing, not what it concludes. */
  private fileNarration(): void {
    const markers = new MarkerFilter();
    const text = (markers.push(this.text) + markers.flush()).trim();
    if (text) this.trace.push({ kind: "narration", text });
    this.text = "";
    this.live.publish({ type: "step_classified", kind: "trace" });
    this.save();
  }

  /** Runs one tool call and returns what the model reads of it. */
  private async call(
    principal: Principal,
    tool: KernelTool | undefined,
    { id: call_id, name, arguments: raw }: ProviderToolCall,
    alone: boolean,
  ): Promise<string> {
    const input = toolArguments(raw);
    if (name === ASK_USER.name) return this.ask(input, alone);
    const step = { call_id, tool: name, title: tool?.title ?? name };
    this.live.publish({ type: "tool_status", ...step, status: "running" });
    const started = performance.now();
    const { status, content, filed } = !tool
      ? { status: "failed" as const, content: JSON.stringify(unavailableTool(name)) }
      : tool.classifyEffect(input) === "read"
        ? await this.read(principal, tool, input)
        : await this.propose(principal, tool, input);
    const duration_ms = Math.max(0, Math.round(performance.now() - started));
    this.trace.push({ kind: "tool", ...step, status, duration_ms, ...filed?.ids });
    this.live.publish({ type: "tool_status", ...step, status, duration_ms });
    filed?.announce();
    return content;
  }

  private async read(principal: Principal, tool: KernelTool, input: unknown): Promise<CallResult> {
    const { store } = this.runtime;
    const { turnId, userId } = this.task;
    const outcome = await tool.execute(principal, input, {
      signal: this.signal,
      channel: "agent",
    });
    if (!outcome.ok) return { status: "failed", content: JSON.stringify(outcome.error) };
    for (const cardId of outcome.referencedRuns ?? []) store.retain(userId, turnId, cardId);
    const { run_id } = outcome.structured;
    if (!tool.card || typeof run_id !== "string")
      return { status: "succeeded", content: outcome.text };
    const shown = outcome.card !== undefined;
    const evidence_id = store.addEvidence(userId, turnId, run_id, shown);
    this.evidence.set(evidence_id, run_id);
    if (shown) this.lastShown = evidence_id;
    return {
      status: "succeeded",
      content: JSON.stringify({ evidence_id, ...outcome.structured }),
      filed: {
        ids: { evidence_id },
        announce: () => {
          this.live.publish({ type: "evidence", evidence_id, run_id });
          if (shown) this.live.publish({ type: "card", run_id });
        },
      },
    };
  }

  /** Files a write for the user to confirm; one that could not run fails as it would have. */
  private async propose(
    principal: Principal,
    tool: KernelTool,
    input: unknown,
  ): Promise<CallResult> {
    const effect = tool.classifyEffect(input);
    const described = await tool.propose(principal, input, {
      signal: this.signal,
      channel: "agent",
    });
    if (!described.ok) return { status: "failed", content: JSON.stringify(described.error) };
    const proposal = this.runtime.store.addProposal(this.task.userId, this.task.turnId, {
      id: randomUUID(),
      tool: tool.name,
      effect: effect === "destructive" ? "destructive" : "mutate",
      title: described.title,
      preview: described.details,
      input: input as Record<string, unknown>,
    });
    const proposal_id = proposal.id;
    this.proposals.push(proposal_id);
    return {
      status: "succeeded",
      content: JSON.stringify({
        ok: true,
        proposal_created: true,
        proposal_id,
        status: "pending_user_confirmation",
        message: "尚未执行，已生成提案等待用户确认，请勿宣称已完成保存或重复提交。",
      }),
      filed: {
        ids: { proposal_id },
        announce: () => this.live.publish({ type: "proposal", proposal }),
      },
    };
  }

  /** Accepts a question for the user, which ends the turn, or tells the model why it cannot. */
  private ask(input: unknown, alone: boolean): string {
    if (!alone)
      return JSON.stringify({
        ok: false,
        message: "`ask_user` 须单独调用，请先读取工具结果后再决定是否追问",
      });
    const parsed = parseClarification(input);
    if (!parsed.ok) return JSON.stringify(parsed);
    this.clarification = parsed.clarification;
    return "";
  }

  /** The brief as it stands, which `text` belongs to unless tool calls follow it. */
  private brief(): Brief {
    const { content, blocks } = composeBrief(
      this.text,
      (id) => this.evidence.has(id),
      this.clarification ? undefined : this.lastShown,
    );
    return {
      content,
      blocks: [
        ...blocks,
        ...this.proposals.map((proposal_id) => ({ kind: "proposal" as const, proposal_id })),
        ...(this.clarification ? [{ kind: "clarification" as const, ...this.clarification }] : []),
      ],
    };
  }

  private save(): Brief {
    const brief = this.brief();
    this.runtime.store.saveProgress(this.task.turnId, { trace: this.trace, ...brief });
    return brief;
  }

  /** Stores how the turn ended before anyone is told. */
  private conclude(end: TurnEnd | undefined): void {
    const { store } = this.runtime;
    const { turnId, userId } = this.task;
    const brief = this.save();
    const exhibits = new Set(
      brief.blocks.flatMap((b) => (b.kind === "exhibit" ? [b.evidence_id] : [])),
    );
    const cited = brief.blocks.flatMap((b) =>
      b.kind === "prose" ? b.citations.map((c) => c.evidence_id) : [],
    );
    // Evidence of an earlier turn that this one cites becomes its own dependency too.
    for (const id of new Set([...exhibits, ...cited]))
      store.addEvidence(userId, turnId, this.evidence.get(id)!, exhibits.has(id));
    const error = end && { code: end.code, message: end.message };
    const status = end?.status ?? "completed";
    const settled = store.settle(turnId, status, error);

    // The cards go ahead of the brief that places them, which then never waits for one.
    for (const evidence_id of exhibits)
      this.live.publish({ type: "exhibit", evidence_id, run_id: this.evidence.get(evidence_id)! });
    this.live.publish({ type: "step_classified", kind: "brief", blocks: shownBlocks(brief) });
    if (this.clarification) this.live.publish({ type: "clarification", ...this.clarification });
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
  /** What the call added to the turn, announced after its status. */
  filed?: { ids: { evidence_id: string } | { proposal_id: string }; announce: () => void };
}
