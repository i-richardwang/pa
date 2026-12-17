import {
  agentHandoffPrompt,
  CrystalAgentHandoffSchema,
  type CrystalBoxPayload,
} from "@pa/kernel/protocol";
import { z } from "zod";
import type { KernelTool, KernelToolOutcome, KernelToolSurface } from "../kernel/tools.ts";
import type { Principal } from "../platform/principal.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import {
  AgentProviderError,
  type AgentModelProvider,
  type ProviderMessage,
  type ProviderTool,
  type ProviderToolCall,
} from "./provider.ts";
import { AgentSessionStore, type AgentSessionRecord, type AgentTurnRecord } from "./store.ts";

export const DEFAULT_AGENT_MAX_STEPS = 10;
const TITLE_LENGTH = 40;
const CARD_UNAVAILABLE = "该卡片已过期，或当前权限与治理策略已不允许查看，请重新运行分析";

export const agentTurnInput = z.strictObject({
  session_id: z.uuid().optional(),
  message: z.string().trim().min(1).max(4000),
  handoff: CrystalAgentHandoffSchema.optional(),
});
export type AgentTurnInput = z.input<typeof agentTurnInput>;

export type AgentToolStatus = "running" | "succeeded" | "failed";

/** Everything a turn streams to the browser; tool progress never carries arguments or SQL. */
export type AgentEvent =
  | { type: "session"; session_id: string; title: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_status"; call_id: string; tool: string; title: string; status: AgentToolStatus }
  | { type: "card"; run_id: string; payload: CrystalBoxPayload }
  | { type: "error"; code: string; message: string }
  | { type: "done"; session_id?: string; run_ids: string[] };

export type AgentCard =
  | { run_id: string; unavailable: false; payload: CrystalBoxPayload }
  | { run_id: string; unavailable: true; reason: string };

export interface AgentSessionView extends AgentSessionRecord {
  turns: (Omit<AgentTurnRecord, "run_ids"> & { cards: AgentCard[] })[];
}

export type ResolveAgentCard = (principal: Principal, runId: string) => Promise<CrystalBoxPayload>;

export interface KernelAgentServiceOptions {
  surface: KernelToolSurface;
  provider: AgentModelProvider;
  db: SqliteDatabase;
  /** Re-renders a run under the caller's live permissions and governance. */
  resolveCard: ResolveAgentCard;
  maxSteps?: number;
  now?: () => Date;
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

const unavailableTool = (name: string): KernelToolOutcome => ({
  ok: false,
  error: {
    code: "TOOL_UNAVAILABLE",
    disposition: "stop_and_explain",
    message: `工具 ${name} 不对智能体开放`,
    next_action: "只调用工具清单中的工具；逐人记录只能由用户在授权卡片内下钻查看。",
  },
});

const runIdOf = (outcome: KernelToolOutcome) =>
  outcome.ok && typeof outcome.structured.run_id === "string"
    ? outcome.structured.run_id
    : undefined;

const withRunReference = (content: string, runIds: readonly string[]) =>
  [content, runIds.length ? `（相关分析 run_id：${runIds.join("、")}）` : ""]
    .filter(Boolean)
    .join("\n\n");

const sessionTitle = (message: string) => {
  const line = message.split("\n")[0]?.trim() ?? "";
  return [...line].length > TITLE_LENGTH ? `${[...line].slice(0, TITLE_LENGTH).join("")}…` : line;
};

/**
 * The built-in web agent. It drives the same model-visible tools, with the same instructions and
 * the caller's own principal, as any external MCP agent; app-only tools and card payloads never
 * reach the model or the conversation log.
 */
export class KernelAgentService {
  private readonly tools: ReadonlyMap<string, KernelTool>;
  private readonly providerTools: readonly ProviderTool[];
  private readonly instructions: string;
  private readonly provider: AgentModelProvider;
  private readonly store: AgentSessionStore;
  private readonly resolveCard: ResolveAgentCard;
  private readonly maxSteps: number;

  constructor(options: KernelAgentServiceOptions) {
    this.tools = new Map(options.surface.modelTools.map((tool) => [tool.name, tool]));
    this.providerTools = options.surface.modelTools.map(providerTool);
    this.instructions = options.surface.instructions;
    this.provider = options.provider;
    this.store = new AgentSessionStore(options.db, options.now);
    this.resolveCard = options.resolveCard;
    this.maxSteps = options.maxSteps ?? DEFAULT_AGENT_MAX_STEPS;
  }

  /** Runs one user turn; every outcome, failures included, arrives as events ending in `done`. */
  async *respond(
    principal: Principal,
    rawInput: unknown,
    signal?: AbortSignal,
  ): AsyncGenerator<AgentEvent> {
    const parsed = agentTurnInput.safeParse(rawInput);
    if (!parsed.success) {
      yield { type: "error", code: "VALIDATION_ERROR", message: "对话请求格式不正确" };
      yield { type: "done", run_ids: [] };
      return;
    }
    const { session_id, message, handoff } = parsed.data;
    const session = session_id
      ? this.store.find(principal.userId, session_id)
      : this.store.create(principal.userId, sessionTitle(message));
    if (!session) {
      yield { type: "error", code: "NOT_FOUND", message: "会话不存在或已删除" };
      yield { type: "done", run_ids: [] };
      return;
    }
    yield { type: "session", session_id: session.id, title: session.title };

    const messages: ProviderMessage[] = [
      { role: "system", content: this.instructions },
      ...this.history(principal.userId, session.id),
      { role: "user", content: handoff ? `${message}\n\n${agentHandoffPrompt(handoff)}` : message },
    ];
    this.store.appendTurn(
      principal.userId,
      session.id,
      "user",
      message,
      handoff ? [handoff.run_id] : [],
    );

    const runIds: string[] = [];
    let text = "";
    let cardShown = false;
    try {
      let finished = false;
      for (let step = 0; step < this.maxSteps && !finished; step++) {
        signal?.throwIfAborted();
        let stepText = "";
        const calls: ProviderToolCall[] = [];
        for await (const event of this.provider.streamTurn(
          { messages, tools: this.providerTools },
          signal,
        )) {
          if (event.type === "text_delta") {
            stepText += event.delta;
            text += event.delta;
            yield event;
          } else calls.push(event.call);
        }
        messages.push({
          role: "assistant",
          content: stepText,
          ...(calls.length > 0 && { tool_calls: calls }),
        });
        finished = calls.length === 0;
        for (const call of calls) {
          const tool = this.tools.get(call.name);
          const progress = {
            type: "tool_status",
            call_id: call.id,
            tool: call.name,
            title: tool?.title ?? call.name,
          } as const;
          yield { ...progress, status: "running" };
          const outcome = tool
            ? await tool.execute(principal, toolArguments(call.arguments))
            : unavailableTool(call.name);
          yield { ...progress, status: outcome.ok ? "succeeded" : "failed" };
          const runId = runIdOf(outcome);
          if (runId && !runIds.includes(runId)) runIds.push(runId);
          if (runId && outcome.ok && tool?.card && outcome.payload !== undefined) {
            cardShown = true;
            yield { type: "card", run_id: runId, payload: outcome.payload as CrystalBoxPayload };
          }
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: outcome.ok ? outcome.text : JSON.stringify(outcome.error),
          });
        }
      }
      if (!finished)
        yield {
          type: "error",
          code: "STEP_LIMIT",
          message: `本轮已达到 ${this.maxSteps} 步上限，请缩小问题范围后继续`,
        };
      const lastRunId = runIds.at(-1);
      if (!cardShown && lastRunId) {
        const card = await this.card(principal, lastRunId);
        if (!card.unavailable) yield { type: "card", run_id: card.run_id, payload: card.payload };
      }
    } catch (error) {
      yield signal?.aborted
        ? { type: "error", code: "ABORTED", message: "已停止生成" }
        : error instanceof AgentProviderError
          ? { type: "error", code: error.code, message: error.message }
          : { type: "error", code: "AGENT_ERROR", message: "智能体运行失败，请稍后重试" };
    } finally {
      if (text || runIds.length)
        this.store.appendTurn(principal.userId, session.id, "assistant", text, runIds);
    }
    yield { type: "done", session_id: session.id, run_ids: runIds };
  }

  listSessions(principal: Principal): AgentSessionRecord[] {
    return this.store.list(principal.userId);
  }

  /** Reopens a session, re-rendering every referenced card under the caller's live permissions. */
  async getSession(principal: Principal, sessionId: string): Promise<AgentSessionView | undefined> {
    const session = this.store.find(principal.userId, sessionId);
    if (!session) return undefined;
    const turns = this.store.turns(principal.userId, sessionId);
    const ids = [...new Set(turns.flatMap((turn) => turn.run_ids))];
    const cards = new Map<string, AgentCard>();
    for (const id of ids) cards.set(id, await this.card(principal, id));
    return {
      ...session,
      turns: turns.map(({ run_ids, ...turn }) => ({
        ...turn,
        cards: run_ids.flatMap((id) => cards.get(id) ?? []),
      })),
    };
  }

  deleteSession(principal: Principal, sessionId: string): boolean {
    return this.store.delete(principal.userId, sessionId);
  }

  /** Prior turns as plain text; referenced runs are carried by id only. */
  private history(userId: string, sessionId: string): ProviderMessage[] {
    return this.store
      .turns(userId, sessionId)
      .filter((turn) => turn.content || turn.run_ids.length)
      .map((turn) => ({ role: turn.role, content: withRunReference(turn.content, turn.run_ids) }));
  }

  private async card(principal: Principal, runId: string): Promise<AgentCard> {
    try {
      return {
        run_id: runId,
        unavailable: false,
        payload: await this.resolveCard(principal, runId),
      };
    } catch {
      return { run_id: runId, unavailable: true, reason: CARD_UNAVAILABLE };
    }
  }
}
