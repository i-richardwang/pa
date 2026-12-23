import type { AgentProposal, ProposalStatus } from "../protocol/agent.ts";
import type { ProviderMessage } from "./provider.ts";

export interface HistoryEntry {
  id: number;
  message: { role: "user" | "assistant"; content: string };
  /** The data of the cards the answer rests on, given back to the model where it fits. */
  figures: string;
  /** What survives of the entry once it is folded: identifiers, never figures. */
  summary: string;
}

interface Exchange {
  asked: HistoryEntry[];
  answered: HistoryEntry[];
}

const HISTORY_BUDGET = 48000;
const FIGURES_OMITTED = "（这一轮所引卡片的数据较多，未放入上下文。需要其中数值时请重新查询。）";

/** Roughly the tokens of a text: one for a CJK character, one for four of anything else. */
export function weightOf(text: string): number {
  const wide = text.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/g)?.length ?? 0;
  return wide + Math.ceil((text.length - wide) / 4);
}
const weigh = (entries: readonly HistoryEntry[]) =>
  entries.reduce((total, e) => total + weightOf(e.message.content), 0);

/**
 * The model's view of a session: strictly alternating user and assistant messages that end with
 * the new `prompt`. A question that never got an answer joins the question after it. One budget
 * covers what was said and the figures behind it, the newest first: whole exchanges survive
 * verbatim, with their figures where those fit as well; everything older folds into one background
 * block heading the first user message. It carries the original goal and the verified tool
 * identifiers of the folded answers, which stay dependencies of the new answer. Whatever figures
 * are left out, the model is told so.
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
  let remaining = budget - (goal ? weigh(goal.asked) : 0);
  const withFigures = new Set<HistoryEntry>();
  const admit = (said: readonly HistoryEntry[]): boolean => {
    const size = weigh(said);
    if (size > remaining) return false;
    remaining -= size;
    for (const entry of said) {
      const figures = weightOf(entry.figures);
      if (figures === 0 || figures > remaining) continue;
      remaining -= figures;
      withFigures.add(entry);
    }
    return true;
  };
  let start = exchanges.length;
  for (let next = exchanges[start - 1]; start > 1 && next; next = exchanges[start - 1]) {
    if (!admit([...next.asked, ...next.answered])) break;
    start--;
  }
  if (goal && start === 1 && admit(goal.answered)) start = 0;
  const contentOf = (said: readonly HistoryEntry[]) =>
    said
      .flatMap((e) => [
        e.message.content,
        ...(e.figures ? [withFigures.has(e) ? e.figures : FIGURES_OMITTED] : []),
      ])
      .join("\n\n");

  const folded: HistoryEntry[] = [];
  for (const entry of exchanges
    .slice(0, start)
    .flatMap((e) => e.answered)
    .reverse()) {
    const size = weightOf(entry.summary);
    if (!entry.summary || size > remaining) continue;
    folded.unshift(entry);
    remaining -= size;
  }
  const background =
    goal && start > 0
      ? [
          "<earlier_conversation>",
          "本会话较早的轮次已折叠，仅保留最初的问题与已验证的工具结果标识。较早的数值已不在上下文中，需要时请重新查询，不要凭印象引用。",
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

/** A parameterless `catalog` result, which heads every conversation instead of being asked for. */
export type Directory = Readonly<Record<string, unknown>>;

/** The parts of the directory every caller with the same grants shares, in prompt order. */
const PUBLISHED = [
  "publication_version",
  "published_at",
  "watermarks",
  "official_views",
  "metrics",
  "sources",
  "terms",
];
const PERSONAL = ["viewer", "personal_metrics", "saved_views", "boards"];
const pick = (directory: Directory, keys: readonly string[]) =>
  JSON.stringify(
    Object.fromEntries(
      keys.flatMap((key) => (directory[key] === undefined ? [] : [[key, directory[key]]])),
    ),
  );

/** The page the user asked from, as far as the directory confirms the caller may see it. */
export interface PageContext {
  card?: { run_id: string; title: string };
  board_id?: string;
  unit_id?: string;
  mentions?: readonly { kind: MentionKind; id: string }[];
}
export const MENTION_KINDS = ["metric", "view", "board", "source", "term"] as const;
type MentionKind = (typeof MENTION_KINDS)[number];

const LISTED: Record<MentionKind, { title: string; id: string; lists: readonly string[] }> = {
  metric: { title: "指标", id: "metric_id", lists: ["metrics", "personal_metrics"] },
  view: { title: "视图", id: "view_id", lists: ["official_views", "saved_views"] },
  board: { title: "看板", id: "board_id", lists: ["boards"] },
  source: { title: "数据源", id: "source_id", lists: ["sources"] },
  term: { title: "业务术语", id: "term_id", lists: ["terms"] },
};

/** A business term goes by its name, everything else by its title. */
type ListedObject = { id: string; title?: string; name?: string };

/** Names an object of the directory; nothing when the caller's directory does not list it. */
function listed(directory: Directory, kind: MentionKind, id: string): string[] {
  const { title, id: key, lists } = LISTED[kind];
  const item = lists
    .flatMap((list) => (directory[list] as ListedObject[] | undefined) ?? [])
    .find((entry) => entry.id === id);
  return item ? [`${title}「${item.title ?? item.name}」（${key}=${id}）`] : [];
}

function pageLines(page: PageContext, directory: Directory): string[] {
  const viewing = [
    ...(page.card ? [`卡片「${page.card.title}」（run_id=${page.card.run_id}）`] : []),
    ...(page.board_id ? listed(directory, "board", page.board_id) : []),
    ...(page.unit_id ? listed(directory, "metric", page.unit_id) : []),
  ];
  const mentioned = (page.mentions ?? []).flatMap((m) => listed(directory, m.kind, m.id));
  return [
    ...(viewing.length ? [`用户当前页面：${viewing.join("、")}`] : []),
    ...(mentioned.length ? [`用户在提问中提及：${mentioned.join("、")}`] : []),
  ];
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

const HOST_RULES = [
  "每次 query 与 explain 的结果附带 evidence_id（如 E1）。正文中 [E1] 单独占一行即展示该卡片，写在句内即标注出处；只引用工具实际返回过的编号。",
  "已用独占一行的 [En] 展示卡片时，直接写关键结论、异常点与因果分析，不要把卡片数据整张手抄成 Markdown 表格；仅在需要跨卡片小规模并排对照时使用紧凑简表。",
  "正文写给业务读者：指标与分组用中文名称，不写字段名、标识或参数名。",
  "定义指标、保存视图、编排看板与认证只会生成提案，由用户确认后才执行；提案生成后说明等待确认即可，不要宣称已完成。",
];

/** Heads the conversation and changes only with a publication, so its prompt prefix stays cached. */
export function workspaceBlock(directory: Directory | undefined): string {
  return [
    "<workspace>",
    ...HOST_RULES,
    ...(directory
      ? [
          "当前工作区公开目录已预置，除非需 `inspect` 查看字段/配方详情，否则无需再调用无参 `catalog`：",
          pick(directory, PUBLISHED),
        ]
      : []),
    "</workspace>",
  ].join("\n");
}

/** What may change between two turns: the caller, their own objects, page and proposals. */
export function callerBlock(
  directory: Directory | undefined,
  page: PageContext,
  proposals: readonly AgentProposal[],
): string {
  return [
    "<caller>",
    ...(directory ? [pick(directory, PERSONAL)] : []),
    ...pageLines(page, directory ?? {}),
    ...(proposals.length
      ? [
          "本会话已有的写操作提案（待确认或已驳回的不要重复提交，除非用户再次要求）：",
          ...proposals.map(proposalLine),
        ]
      : []),
    "</caller>",
  ].join("\n");
}

/** Places the published directory first and the caller's block right before the newest question. */
export function grounded(
  messages: readonly ProviderMessage[],
  workspace: string,
  caller: string,
): ProviderMessage[] {
  const last = messages.length - 1;
  return messages.map((message, i) =>
    message.role === "user" && (i === 0 || i === last)
      ? {
          role: "user",
          content: [
            ...(i === 0 ? [workspace] : []),
            ...(i === last ? [caller] : []),
            message.content,
          ].join("\n\n"),
        }
      : message,
  );
}
