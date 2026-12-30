import { type CrystalAgentHandoff, PRODUCT_NAME, referenceVersion } from "@pa/kernel/protocol";
import { AgentRequestError } from "./errors.ts";
import type { AgentProposal, ProposalStatus } from "../protocol/agent.ts";
import type { ProviderMessage } from "./provider.ts";
import type { StoredTurn } from "./store.ts";

/** What the model reads of one stored turn, which folding may rewrite. */
export interface TurnMessages {
  turnId: number;
  messages: ProviderMessage[];
}

/**
 * Folding starts above `high` tokens and goes on until `low`, so the prompt then holds still. A
 * conversation still above `max` is not sent.
 */
export interface ContextLimits {
  high: number;
  low: number;
  max: number;
}
/** The limits of a model's context window, which also has to hold its reply. */
export function contextLimits(windowTokens: number): ContextLimits {
  const reserve = Math.min(16_000, Math.floor(windowTokens * 0.15));
  const max = windowTokens - reserve;
  return { high: Math.floor(max * 0.72), low: Math.floor(max * 0.36), max };
}
export const CONTEXT_LIMITS = contextLimits(128_000);

/** The call that heads a session, which the host makes in the model's place. */
export const HOST_CATALOG = "host_catalog";
export const HOST_NOTE = `## 当前宿主：${PRODUCT_NAME}
- 会话首轮已自动加载可见目录；用户消息末尾可能附有宿主补充的对象引用、数据更新提示或本会话的提案状态，用来理解指代。
- 需要查数时直接调用工具，不必先预告步骤；遇到会改变结论的歧义且无法靠工具自行确认时，优先调用 \`ask_user\` 请用户选择。
- 解读结果时直接用卡片名称指代，不用“如上”“如下”定位；${PRODUCT_NAME} 会直接展示结果卡并按权限自动展开名单卡，无需贴 console_url 或名单链接，也无需提示点击。
- 仅在用户明确要求修改时才调用写工具，直接提交即可（无需先传 \`dry_run\` 或 \`expect_digest\`，控制台会自动生成待确认提案）；同一份原件的多处改动尽量合并为一次 \`revise\`。
- 写操作默认生成待确认提案；若用户已授权直接修改当前原件且变更在授权范围内，则会直接执行。始终以工具返回状态为准：只有 \`executed\` 才表示已写入；\`pending_user_confirmation\` 由界面提供确认入口，不要追问确认或重复提交。`;
const UNFINISHED = "（该回复未完成。）";
/** A result shorter than this is worth no more folded. */
const FOLDABLE_TOKENS = 200;

/** Roughly the tokens of a text: one for a CJK character, one for four of anything else. */
function weightOf(text: string): number {
  const wide = text.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/g)?.length ?? 0;
  return wide + Math.ceil((text.length - wide) / 4);
}
export const weigh = (messages: readonly ProviderMessage[]): number =>
  messages.reduce(
    (total, m) =>
      total +
      weightOf(m.content) +
      ("tool_calls" in m ? (m.tool_calls ?? []) : []).reduce(
        (n, c) => n + weightOf(c.arguments),
        0,
      ),
    0,
  );

/**
 * A stored turn as the next one repeats it. One that stopped early may lack results its calls
 * need, or any conclusion; both are made up here, always in the same words.
 */
export function recall({ id, role, content, status, messages }: StoredTurn): TurnMessages {
  const recalled = [...(messages ?? (content ? [{ role, content }] : []))];
  if (role === "user" || status === "completed") return { turnId: id, messages: recalled };
  const asked = recalled.findLastIndex((m) => m.role === "assistant");
  const step = recalled[asked];
  if (step?.role === "assistant")
    for (const { id: tool_call_id } of (step.tool_calls ?? []).slice(recalled.length - asked - 1))
      recalled.push({ role: "tool", tool_call_id, content: "（未执行）" });
  const last = recalled.at(-1);
  if (last?.role !== "assistant" || last.tool_calls)
    recalled.push({ role: "assistant", content: UNFINISHED });
  else if (!last.content.endsWith(UNFINISHED))
    recalled[recalled.length - 1] = { ...last, content: `${last.content}\n\n${UNFINISHED}` };
  return { turnId: id, messages: recalled };
}

const FOLDED_TITLE_LIMIT = 40;

/** The run (and card title, if any) a `query` or `explain` result names; a refusal names none. */
function runIn(content: string): { runId: string; title?: string } | undefined {
  const { run_id, title } = JSON.parse(content) as { run_id?: unknown; title?: unknown };
  if (typeof run_id !== "string" || !run_id) return undefined;
  const trimmed = typeof title === "string" ? title.trim() : "";
  const short =
    trimmed && [...trimmed].length > FOLDED_TITLE_LIMIT
      ? `${[...trimmed].slice(0, FOLDED_TITLE_LIMIT).join("")}…`
      : trimmed;
  return { runId: run_id, ...(short && { title: short }) };
}

/**
 * What stands for a folded result; nothing for one that stays: the directory that heads the
 * session, and whatever is too short. A stand-in is itself too short to be folded again.
 */
function folded(message: ProviderMessage, tool: string | undefined): ProviderMessage | undefined {
  if (message.role !== "tool" || message.tool_call_id === HOST_CATALOG) return undefined;
  if (weightOf(message.content) < FOLDABLE_TOKENS) return undefined;
  const run = tool === "query" || tool === "explain" ? runIn(message.content) : undefined;
  const content = run
    ? `（较早查询结果已折叠，run_id=${run.runId}${run.title ? `，标题「${run.title}」` : ""}；如需明细数值请重新查询或引用该 run_id）`
    : `（较早 ${tool ?? "工具"} 结果已折叠；如需内容请重新调用）`;
  // The model may have made up a tool name of any length.
  return weightOf(content) < FOLDABLE_TOKENS ? { ...message, content } : undefined;
}

/**
 * Folds the oldest results of `turns` in place until the conversation, `tokens` long, is down to
 * `limits.low`. Calls keep their results, folded or not, and the results of the last step, which
 * the model has not read yet, stay whole. Returns the new length and the turns it changed.
 */
export function fold(
  turns: readonly TurnMessages[],
  tokens: number,
  limits: Pick<ContextLimits, "high" | "low">,
) {
  const changed = new Set<TurnMessages>();
  if (tokens <= limits.high) return { tokens, changed };
  const last = turns.at(-1)?.messages ?? [];
  const unread = last.slice(last.findLastIndex((m) => m.role === "assistant"));
  for (const turn of turns) {
    let calls: { id: string; name: string }[] = [];
    for (const [i, message] of turn.messages.entries()) {
      if (tokens <= limits.low) return { tokens, changed };
      if (message.role === "assistant") calls = message.tool_calls ?? [];
      if (message.role !== "tool" || unread.includes(message)) continue;
      const stub = folded(message, calls.find((c) => c.id === message.tool_call_id)?.name);
      if (!stub) continue;
      tokens -= weigh([message]) - weigh([stub]);
      turn.messages[i] = stub;
      changed.add(turn);
    }
  }
  return { tokens, changed };
}

/** A parameterless `catalog` result: everything the caller may see, by id. */
export type Directory = Readonly<Record<string, unknown>>;

export const MENTION_KINDS = ["metric", "view", "board", "source", "term"] as const;
type MentionKind = (typeof MENTION_KINDS)[number];

/** Where a question was asked and what it names; only what the directory lists is passed on. */
export interface PageContext {
  cards?: readonly CrystalAgentHandoff[];
  board_id?: string;
  unit_id?: string;
  /** The version read, where it was one of its own; the current one without it. */
  unit_version?: string;
  mentions?: readonly { kind: MentionKind; id: string; version?: string }[];
}

/** What the caller may be told of: all they see now, and a metric as an earlier version has it. */
export interface Visible {
  directory: Directory;
  metricAt: (id: string, version: string) => { title: string } | undefined;
}

const LISTED: Record<MentionKind, { title: string; id: string; lists: readonly string[] }> = {
  metric: { title: "指标", id: "metric_id", lists: ["metrics", "personal_metrics"] },
  view: { title: "视图", id: "view_id", lists: ["official_views", "saved_views"] },
  board: { title: "看板", id: "board_id", lists: ["boards"] },
  source: { title: "数据源", id: "source_id", lists: ["sources"] },
  term: { title: "业务术语", id: "term_id", lists: ["terms"] },
};

interface QuestionReference {
  label: string;
  handle: string;
  versionNote?: string;
}

/** Names an object the caller sees, at `version` if one is given; nothing when they do not. */
function listed(
  { directory, metricAt }: Visible,
  kind: MentionKind,
  id: string,
  version?: string,
): QuestionReference[] {
  const { title, id: key, lists } = LISTED[kind];
  const item = lists
    .flatMap(
      (list) =>
        (directory[list] as { id: string; title?: string; name?: string; version?: string }[]) ??
        [],
    )
    .find((entry) => entry.id === id);
  if (kind === "metric" && version !== undefined) {
    const metric = metricAt(id, version);
    if (!metric)
      throw new AgentRequestError(409, "HANDOFF_UNAVAILABLE", "引用的指标版本已失效或无权访问");
    return [
      {
        label: `${title}「${metric.title}」`,
        handle: `metric_id=${id}，version=${version}，catalog(${JSON.stringify({ inspect: { metrics: [`${id}@${version}`] } })})`,
        versionNote: referenceVersion(version, item?.version),
      },
    ];
  }
  // A business term goes by its name, everything else by its title.
  return item ? [{ label: `${title}「${item.title ?? item.name}」`, handle: `${key}=${id}` }] : [];
}

const PROPOSAL_STATUS: Record<ProposalStatus, string> = {
  pending: "待用户确认",
  executing: "正在执行",
  executed: "已执行",
  dismissed: "用户已驳回",
  expired: "已失效",
};
const proposalLine = ({ title, tool, status, result, error_message }: AgentProposal) =>
  [
    `- ${PROPOSAL_STATUS[status]}：${title}（${tool}）`,
    ...Object.entries(result ?? {}).map(([key, value]) => `${key}=${value}`),
    ...(error_message ? [`上次执行失败：${error_message}`] : []),
  ].join(" ");

/** A question as the model reads it: what the user wrote, then what the host knows beside it. */
export function prepareQuestion(
  prompt: string,
  visible: Visible,
  { cards = [], board_id, unit_id, unit_version, mentions = [] }: PageContext,
  proposals: readonly AgentProposal[],
  newPublication: string | undefined,
): { content: string; attachments: string[] } {
  const describe = ({ label, handle }: QuestionReference) => `${label}（${handle}）`;
  const viewing: QuestionReference[] = [
    ...cards.map((card) => ({ label: `卡片「${card.title}」`, handle: JSON.stringify(card) })),
    ...(board_id ? listed(visible, "board", board_id) : []),
    ...(unit_id ? listed(visible, "metric", unit_id, unit_version) : []),
  ];
  const mentioned = mentions.flatMap((m) => listed(visible, m.kind, m.id, m.version));
  const notes = [
    ...(viewing.length ? [`用户引用：${viewing.map(describe).join("、")}`] : []),
    ...(mentioned.length ? [`用户在提问中提及：${mentioned.map(describe).join("、")}`] : []),
    ...(proposals.length
      ? [
          "本会话的写操作提案（待确认或已驳回的不要重复提交，除非用户再次要求）：",
          ...proposals.map(proposalLine),
        ]
      : []),
    ...(newPublication ? [`数据已更新到 ${newPublication}，需要目录时重新调用 catalog。`] : []),
  ];
  const references = new Map([...viewing, ...mentioned].map((ref) => [ref.handle, ref]));
  return {
    content: [prompt, ...(notes.length ? [notes.join("\n")] : [])].join("\n\n"),
    attachments: [...references.values()].map(({ label, versionNote }) =>
      versionNote ? `${label} ${versionNote}` : label,
    ),
  };
}
