import {
  agentHandoffPrompt,
  agentHandoff,
  OrgScopeSchema,
  type CrystalBoxPayload,
} from "@pa/kernel/protocol";
import { z } from "zod";
import type { KernelTool, KernelToolOutcome, KernelToolSurface } from "../kernel/tools.ts";
import type { Principal } from "../platform/principal.ts";
import type {
  AgentCard,
  AgentEvent,
  AgentSessionRecord,
  AgentSessionView,
  AgentTurnView,
} from "../protocol/agent.ts";
import type { SqliteDatabase } from "../storage/sqlite.ts";
import {
  AgentProviderError,
  type AgentModelProvider,
  type ProviderMessage,
  type ProviderTool,
  type ProviderToolCall,
} from "./provider.ts";
import { AgentSessionStore, type StoredAgentSession } from "./store.ts";

export const DEFAULT_AGENT_MAX_STEPS = 10;
const TITLE_LENGTH = 40;
const CARD_UNAVAILABLE = "无法在当前权限与治理策略下验证该卡片，请重新运行分析";
const TURN_REDACTED = "无法在当前权限与治理策略下验证该历史回复，内容已隐藏";

export const agentTurnInput = z.strictObject({
  session_id: z.uuid().optional(),
  message: z.string().trim().min(1).max(4000),
  handoff: z
    .strictObject({ run_id: z.string().min(1).max(200), org_override: OrgScopeSchema.optional() })
    .optional(),
});
export type AgentTurnInput = z.input<typeof agentTurnInput>;

interface AgentContext {
  viewer: unknown;
  covers: (recorded: unknown) => boolean;
  /** Refuses a card the caller is no longer authorized for; `stale` marks an earlier publication. */
  resolveCard: (
    id: string,
    scope?: z.infer<typeof OrgScopeSchema>,
  ) => Promise<{ payload: CrystalBoxPayload; stale: boolean }>;
}
export interface KernelAgentServiceOptions {
  surface: KernelToolSurface;
  provider: AgentModelProvider;
  db: SqliteDatabase;
  agentContext: (p: Principal) => Promise<AgentContext>;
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

interface HistoryEntry {
  id: number;
  message: { role: "user" | "assistant"; content: string };
  summary: string;
}

interface Exchange {
  asked: HistoryEntry[];
  answered: HistoryEntry[];
}

const HISTORY_BUDGET = 48000;
const contentOf = (entries: HistoryEntry[]) => entries.map((e) => e.message.content).join("\n\n");
const sizeOf = (entries: HistoryEntry[]) =>
  entries.reduce((total, e) => total + e.message.content.length, 0);

/**
 * The model's view of a session: strictly alternating user and assistant messages that end with
 * the new `prompt`. A question that never got an answer joins the question after it. Within the
 * budget the most recent whole exchanges survive verbatim; everything older folds into one
 * background block heading the first user message. It carries the original goal and the verified
 * tool identifiers of the folded answers, which stay dependencies of the new answer.
 */
export function conversation(entries: HistoryEntry[], prompt: string, budget = HISTORY_BUDGET) {
  const exchanges: Exchange[] = [];
  for (const entry of entries) {
    const open = exchanges.at(-1);
    if (entry.message.role !== "user") open?.answered.push(entry);
    else if (open && open.answered.length === 0) open.asked.push(entry);
    else exchanges.push({ asked: [entry], answered: [] });
  }
  const goal = exchanges[0];
  let remaining = budget - (goal ? sizeOf(goal.asked) : 0);
  let start = exchanges.length;
  while (start > 1) {
    const { asked, answered } = exchanges[start - 1]!;
    const size = sizeOf(asked) + sizeOf(answered);
    if (size > remaining) break;
    remaining -= size;
    start--;
  }
  if (goal && start === 1 && sizeOf(goal.answered) <= remaining) start = 0;

  const folded: HistoryEntry[] = [];
  for (const entry of exchanges
    .slice(0, start)
    .flatMap((e) => e.answered)
    .reverse()) {
    if (!entry.summary || entry.summary.length > remaining) continue;
    folded.unshift(entry);
    remaining -= entry.summary.length;
  }
  const background =
    goal && start > 0
      ? [
          "<earlier_conversation>",
          "本会话较早的轮次已折叠，仅保留最初的问题与已验证的工具结果标识。",
          `最初的问题：${contentOf(goal.asked)}`,
          ...(folded.length ? ["已验证的工具结果："] : []),
          ...folded.map((e) => `- ${e.summary.replace(/\s+/g, " ")}`),
          "</earlier_conversation>",
        ].join("\n")
      : undefined;

  const kept = exchanges.slice(start);
  const messages: ProviderMessage[] = kept.flatMap((e) => [
    { role: "user" as const, content: contentOf(e.asked) },
    ...(e.answered.length ? [{ role: "assistant" as const, content: contentOf(e.answered) }] : []),
  ]);
  const unanswered = messages.at(-1)?.role === "user" ? messages.pop()!.content : undefined;
  messages.push({ role: "user", content: [unanswered, prompt].filter(Boolean).join("\n\n") });
  if (background)
    messages[0] = { role: "user", content: `${background}\n\n${messages[0]!.content}` };

  const used = new Set([
    ...(start > 0 && goal ? goal.asked : []),
    ...folded,
    ...kept.flatMap((e) => [...e.asked, ...e.answered]),
  ]);
  return { messages, ids: entries.filter((e) => used.has(e)).map((e) => e.id) };
}

const sessionTitle = (message: string) => {
  const line = message.split("\n")[0]?.trim() ?? "";
  return [...line].length > TITLE_LENGTH ? `${[...line].slice(0, TITLE_LENGTH).join("")}…` : line;
};

/**
 * The built-in web agent. It drives the same model-visible tools, with the same instructions and
 * the caller's own principal, as any external MCP agent; app-only tools and card payloads never
 * reach the model.
 */
export class KernelAgentService {
  private readonly surface: KernelToolSurface;
  private readonly provider: AgentModelProvider;
  private readonly store: AgentSessionStore;
  private readonly agentContext: KernelAgentServiceOptions["agentContext"];
  private readonly active = new Set<string>();
  private readonly maxSteps: number;

  constructor(options: KernelAgentServiceOptions) {
    this.surface = options.surface;
    this.provider = options.provider;
    this.store = new AgentSessionStore(options.db, options.now);
    this.agentContext = options.agentContext;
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
    const live = await this.agentContext(principal);
    const currentViewerJson = JSON.stringify(live.viewer);
    let prompt = message;
    if (handoff) {
      try {
        const { payload } = await live.resolveCard(handoff.run_id, handoff.org_override);
        prompt += `\n\n${agentHandoffPrompt(agentHandoff(payload))}`;
        if (handoff.org_override)
          prompt += `\n本次组织筛选 org_scope：${JSON.stringify(handoff.org_override)}`;
      } catch {
        yield { type: "error", code: "HANDOFF_UNAVAILABLE", message: "卡片不可用，请重新运行分析" };
        yield { type: "done", run_ids: [] };
        return;
      }
    }
    const session = session_id
      ? this.store.findWithScope(principal.userId, session_id)
      : this.store.create(principal.userId, sessionTitle(message), currentViewerJson);
    if (!session) {
      yield { type: "error", code: "NOT_FOUND", message: "会话不存在或已删除" };
      yield { type: "done", run_ids: [] };
      return;
    }
    if (this.active.has(session.id)) {
      yield { type: "error", code: "SESSION_BUSY", message: "该会话正在生成回复，请稍后重试" };
      yield { type: "done", run_ids: [] };
      return;
    }
    const runIds: string[] = [];
    this.active.add(session.id);
    try {
      yield { type: "session", session_id: session.id, title: session.title };

      const prior = conversation(
        session_id ? (await this.validatedTurns(principal, session, live)).history : [],
        prompt,
      );
      const visible = this.surface.modelToolsFor(principal);
      const tools = new Map(visible.map((t) => [t.name, t]));
      const providerTools = visible.map(providerTool);
      const messages: ProviderMessage[] = [
        { role: "system", content: this.surface.instructions },
        ...prior.messages,
      ];
      const userTurnId = this.store.appendTurn(
        principal.userId,
        session.id,
        "user",
        message,
        [],
        currentViewerJson,
        prior.ids,
      );

      const summaries: string[] = [];
      const presented = new Set<string>();
      let text = "";

      try {
        let finished = false;
        for (let step = 0; step < this.maxSteps && !finished; step++) {
          signal?.throwIfAborted();
          let stepText = "";
          const calls: ProviderToolCall[] = [];
          for await (const event of this.provider.streamTurn(
            { messages, tools: providerTools },
            signal,
          )) {
            if (event.type === "text_delta") {
              if (!stepText && text && event.delta) {
                text += "\n\n";
                yield { type: "text_delta", delta: "\n\n" };
              }
              stepText += event.delta;
              text += event.delta;
              yield event;
            } else if (event.type === "tool_call") calls.push(event.call);
          }
          messages.push({
            role: "assistant",
            content: stepText,
            ...(calls.length > 0 && { tool_calls: calls }),
          });
          finished = calls.length === 0;
          for (const call of calls) {
            signal?.throwIfAborted();
            const tool = tools.get(call.name);
            const progress = {
              type: "tool_status",
              call_id: call.id,
              tool: call.name,
              title: tool?.title ?? call.name,
            } as const;
            yield { ...progress, status: "running" };
            const outcome = tool
              ? await tool.execute(principal, toolArguments(call.arguments), {
                  signal,
                  channel: "agent",
                })
              : unavailableTool(call.name);
            yield { ...progress, status: outcome.ok ? "succeeded" : "failed" };
            if (outcome.ok)
              for (const key of ["metric_id", "view_id", "board_id"]) {
                const id = outcome.structured[key];
                if (typeof id === "string") summaries.push(`${call.name} ${key}=${id}`);
              }
            const runId = runIdOf(outcome);
            if (runId && !runIds.includes(runId)) runIds.push(runId);
            if (outcome.ok)
              for (const ref of outcome.referencedRuns ?? [])
                if (!runIds.includes(ref)) runIds.push(ref);
            if (runId && outcome.ok && tool?.card && outcome.payload !== undefined) {
              presented.add(runId);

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
      } catch (error) {
        yield signal?.aborted
          ? { type: "error", code: "ABORTED", message: "已停止生成" }
          : error instanceof AgentProviderError
            ? { type: "error", code: error.code, message: error.message }
            : { type: "error", code: "AGENT_ERROR", message: "智能体运行失败，请稍后重试" };
      } finally {
        if (text || runIds.length || summaries.length)
          this.store.appendTurn(
            principal.userId,
            session.id,
            "assistant",
            text,
            handoff ? [...new Set([...runIds, handoff.run_id])] : runIds,
            currentViewerJson,
            [...prior.ids, userTurnId],
            presented,
            summaries.join(", ").slice(0, 1000),
          );
      }
    } finally {
      this.active.delete(session.id);
    }
    yield { type: "done", session_id: session.id, run_ids: runIds };
  }

  listSessions(principal: Principal): AgentSessionRecord[] {
    return this.store.list(principal.userId);
  }

  /** Reopens a session, re-rendering every referenced card and redacting tainted history. */
  async getSession(principal: Principal, sessionId: string): Promise<AgentSessionView | undefined> {
    const session = this.store.findWithScope(principal.userId, sessionId);
    if (!session) return undefined;
    const { viewer_json: _, ...publicSession } = session;
    const { ui } = await this.validatedTurns(
      principal,
      session,
      await this.agentContext(principal),
    );
    return { ...publicSession, turns: ui };
  }

  deleteSession(principal: Principal, sessionId: string): boolean {
    return this.store.delete(principal.userId, sessionId);
  }

  /**
   * Single validation boundary for both UI rendering (`getSession`) and LLM context (`history`).
   * Every turn (user and assistant) must pass its recorded viewer scope, every turn id recorded in
   * `context_turn_ids` must still be clean (exact DAG provenance across branch rejoins), and every
   * referenced card must still be available. Any turn failing those checks is excluded from LLM
   * history, and failed assistant turns are redacted in UI.
   */
  private async validatedTurns(
    principal: Principal,
    session: StoredAgentSession,
    live: AgentContext,
  ): Promise<{ ui: AgentTurnView[]; history: HistoryEntry[] }> {
    const rawTurns = this.store.turns(principal.userId, session.id);
    const clean = new Set<number>();
    let legacyTainted = false;
    const ui: AgentTurnView[] = [];
    const historyEntries: HistoryEntry[] = [];
    for (const turn of rawTurns) {
      // A turn carries its exact DAG dependencies; one recorded without them (null
      // `context_turn_ids`) cannot prove branch provenance across rejoins and therefore stays
      // monotonically fail-closed once any earlier turn fails.
      const depsOk =
        turn.context_turn_ids !== null
          ? turn.context_turn_ids.every((id) => clean.has(id))
          : !legacyTainted;
      const scopeJson = turn.viewer_json ?? session.viewer_json;
      const scopeOk = depsOk && scopeJson !== null && live.covers(scopeJson);
      const cards: AgentCard[] = [];
      let cardsOk = scopeOk;
      if (cardsOk && turn.run_ids.length > 0) {
        for (const id of turn.run_ids) {
          let card: AgentCard;
          try {
            const { payload, stale } = await live.resolveCard(id);
            card = {
              run_id: id,
              payload,
              unavailable: false,
              ...(stale && { stale_publication: true }),
            };
          } catch {
            card = { run_id: id, unavailable: true, reason: CARD_UNAVAILABLE };
          }
          if (turn.card_ids.includes(id)) cards.push(card);
          if (card.unavailable) cardsOk = false;
        }
      }
      const {
        run_ids,
        card_ids,
        viewer_json: _,
        tool_summary,
        context_turn_ids: ___,
        ...base
      } = turn;
      if (!cardsOk) {
        if (turn.context_turn_ids === null) legacyTainted = true;
        const prev = historyEntries.at(-1);
        if (
          turn.role === "assistant" &&
          prev?.message.role === "user" &&
          (turn.context_turn_ids === null || turn.context_turn_ids.at(-1) === prev.id)
        ) {
          historyEntries.pop();
          clean.delete(prev.id);
        }
        const unavailableCards: AgentCard[] = card_ids.map((run_id) => ({
          run_id,
          unavailable: true,
          reason: CARD_UNAVAILABLE,
        }));
        ui.push(
          turn.role === "assistant"
            ? { ...base, content: TURN_REDACTED, redacted: true, cards: unavailableCards }
            : { ...base, cards: unavailableCards },
        );
        continue;
      }
      clean.add(turn.id);
      ui.push({ ...base, cards });
      if (turn.content || run_ids.length || tool_summary)
        historyEntries.push({
          id: turn.id,
          summary: withRunReference(tool_summary, run_ids),
          message: {
            role: turn.role,
            content: withRunReference(
              [turn.content, tool_summary].filter(Boolean).join("\n"),
              run_ids,
            ),
          },
        });
    }
    return { ui, history: historyEntries };
  }
}
