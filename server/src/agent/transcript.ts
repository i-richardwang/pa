import {
  type AttributionPayload,
  type CardPayload,
  type CardSourceMeta,
  type CrystalBoxPayload,
  isAttribution,
} from "@pa/kernel/protocol";
import type { AgentCard, AgentProposal, AgentTurnView, EvidenceItem } from "../protocol/agent.ts";
import { type Brief, citedText, composeBrief, shownBlocks } from "./brief.ts";
import { attributionFollowups, legalFollowups } from "./followups.ts";
import { type EvidenceTable, verifyNumbers } from "./grounding.ts";
import type { HistoryEntry } from "./prompt.ts";
import type { AgentSessionStore, StoredSession, StoredTurn } from "./store.ts";

const CARD_UNAVAILABLE = "无法在当前权限与治理策略下验证该卡片，请重新运行分析";
const TURN_REDACTED = "你的权限或数据规则有变化，这段回答已隐藏";

/** The caller's current permissions over what a conversation recorded, for one request. */
export interface AgentContext {
  viewer: unknown;
  covers: (recorded: unknown) => boolean;
  /** Refuses a card the caller is no longer authorized for; `stale` marks an earlier publication. */
  resolveCard: (id: string) => Promise<{ payload: CardPayload; stale: boolean }>;
  modelView: (payload: CrystalBoxPayload) => EvidenceTable & { clock_points: readonly string[] };
  attributionView: (payload: AttributionPayload) => {
    dimensions: readonly { slices: readonly unknown[] }[];
  };
  sources: () => readonly CardSourceMeta[];
}

export async function agentCard(live: AgentContext, run_id: string): Promise<AgentCard> {
  try {
    const { payload, stale } = await live.resolveCard(run_id);
    return { run_id, payload, unavailable: false, ...(stale && { stale_publication: true }) };
  } catch {
    return { run_id, unavailable: true, reason: CARD_UNAVAILABLE };
  }
}

type AvailableCard = Extract<AgentCard, { unavailable: false }>;

/** A stored turn judged under the caller's current permissions. */
export interface JudgedTurn {
  turn: StoredTurn;
  /** Every card and every turn it depends on may still be shown; otherwise nothing of it may. */
  clean: boolean;
  /** Whether a model may still read it. */
  recallable: boolean;
  cards: ReadonlyMap<string, AvailableCard>;
  proposals: AgentProposal[];
}

/**
 * The single boundary between what a session stored and what anyone may read of it, a person or a
 * model. A turn is clean only when the caller covers the viewer it recorded, every turn in its
 * `context_turn_ids` is clean, and every card it depends on, shown or not, still resolves.
 */
export async function judgeTurns(
  store: AgentSessionStore,
  userId: string,
  session: StoredSession,
  live: AgentContext,
): Promise<JudgedTurn[]> {
  const proposals = Map.groupBy(store.proposals(userId, session.id), (p) => p.turn_id);
  const judged = new Map<number, JudgedTurn>();
  for (const turn of store.turns(userId, session.id)) {
    const cards = new Map<string, AvailableCard>();
    let clean =
      turn.context_turn_ids.every((id) => judged.get(id)?.recallable) &&
      live.covers(turn.viewer_json ?? session.viewer_json);
    if (clean)
      for (const { card_id } of turn.references) {
        const card = await agentCard(live, card_id);
        if (card.unavailable) clean = false;
        else cards.set(card_id, card);
      }
    judged.set(turn.id, {
      turn,
      clean,
      recallable: clean,
      cards,
      proposals: proposals.get(turn.id) ?? [],
    });
    // A question whose answer is hidden would read as unanswered, so the model sees neither.
    const asked = judged.get(turn.context_turn_ids.at(-1) ?? -1);
    if (!clean && turn.role === "assistant" && asked?.turn.role === "user")
      asked.recallable = false;
  }
  return [...judged.values()];
}

/** The brief of a turn. One recorded before briefs had blocks reads as prose with its last card. */
function briefOf({ content, blocks, references }: StoredTurn): Brief {
  if (blocks) return { content, blocks };
  const shown = references.findLast((r) => r.presented && r.evidence_id);
  return composeBrief(content, () => false, shown?.evidence_id);
}

const evidenceOf = ({ turn, cards }: JudgedTurn) =>
  turn.references.flatMap(({ card_id, evidence_id, presented }) => {
    const card = cards.get(card_id);
    return card && evidence_id ? [{ evidence_id, presented, payload: card.payload }] : [];
  });

/** A judged turn as its session shows it. `last` marks the session's newest turn. */
export function turnView(judged: JudgedTurn, live: AgentContext, last: boolean): AgentTurnView {
  const { turn, clean, cards } = judged;
  const { id, role, created_at, status } = turn;
  const shown = turn.references.filter((r) => r.presented).map((r) => r.card_id);
  const view = {
    id,
    role,
    content: turn.content,
    created_at,
    cards: shown.map(
      (run_id): AgentCard =>
        (clean && cards.get(run_id)) || { run_id, unavailable: true, reason: CARD_UNAVAILABLE },
    ),
  };
  if (role === "user") return view;
  if (!clean)
    return {
      ...view,
      content: TURN_REDACTED,
      redacted: true,
      status,
      trace: [],
      brief: [],
      evidence: [],
      proposals: [],
    };
  const evidence = evidenceOf(judged);
  const brief = briefOf(turn);
  const blocks = verifyNumbers(
    shownBlocks(brief),
    new Map(
      evidence.map(({ evidence_id, payload }) => [
        evidence_id,
        isAttribution(payload) ? payload : live.modelView(payload),
      ]),
    ),
  );
  const exhibit = brief.blocks.find((b) => b.kind === "exhibit");
  const main = exhibit && evidence.find((e) => e.evidence_id === exhibit.evidence_id);
  return {
    ...view,
    status,
    ...(turn.error && { error: turn.error }),
    trace: turn.trace,
    brief: blocks,
    evidence: evidence.map(
      ({ evidence_id, presented, payload }): EvidenceItem => ({
        evidence_id,
        run_id: payload.run_id,
        title: payload.title,
        trust_badge: payload.trust_badge,
        presented,
        ...(isAttribution(payload)
          ? { base_run_id: payload.base_run_id, row_count: payload.dimensions.length }
          : { row_count: payload.rows.length }),
      }),
    ),
    proposals: judged.proposals,
    ...(last &&
      status === "completed" &&
      main && {
        followups: isAttribution(main.payload)
          ? attributionFollowups(main.payload)
          : legalFollowups(
              main.payload,
              live.sources(),
              evidence.some(
                ({ payload }) =>
                  isAttribution(payload) && payload.base_run_id === main.payload.run_id,
              ),
            ),
      }),
  };
}

/** Answers whose exhibits the model gets back as figures, and how much of each. */
const RECALLED_ANSWERS = 2;
const RECALLED_ROWS = 15;
const RECALLED_SLICES = 5;

/** The figures of an exhibit, so the model need not have copied them into its prose. */
function projected(evidence_id: string, payload: CardPayload, live: AgentContext): string {
  if (isAttribution(payload)) {
    const { dimensions, ...view } = live.attributionView(payload);
    return `<evidence id="${evidence_id}">${JSON.stringify({
      ...view,
      dimensions: dimensions.map((d) => ({ ...d, slices: d.slices.slice(0, RECALLED_SLICES) })),
    })}</evidence>`;
  }
  const { columns, rows, overall_row, total_rows, clock_points, comparison } =
    live.modelView(payload);
  return `<evidence id="${evidence_id}">${JSON.stringify({
    title: payload.title,
    clock_points,
    columns: columns.map(({ key, title, quantity }) => ({ key, title, quantity })),
    rows: rows.slice(0, RECALLED_ROWS),
    ...(overall_row && { overall_row }),
    total_rows,
    ...(comparison && {
      comparison: { ...comparison, deltas: comparison.deltas.slice(0, RECALLED_ROWS) },
    }),
  })}</evidence>`;
}

const readable = ({ recallable, turn }: JudgedTurn) => recallable && turn.status !== "running";

/**
 * The figures of the cards the latest of `turns` exhibited, each card once. They stand apart from
 * the answers, which would otherwise change from turn to turn as newer ones push theirs out.
 */
export function recalledEvidence(turns: readonly JudgedTurn[], live: AgentContext): string[] {
  const recent = turns
    .filter((t) => readable(t) && t.turn.role === "assistant")
    .slice(-RECALLED_ANSWERS);
  const shown = new Map(
    recent.flatMap((judged) => {
      const { blocks } = briefOf(judged.turn);
      return evidenceOf(judged)
        .filter((e) => blocks.some((b) => b.kind === "exhibit" && b.evidence_id === e.evidence_id))
        .map((e) => [e.evidence_id, e.payload] as const);
    }),
  );
  return [...shown].map(([id, payload]) => projected(id, payload, live));
}

/** An answer as the model reads it back. */
function answered({ turn }: JudgedTurn): string[] {
  const text = citedText(briefOf(turn));
  return [text, ...(text && turn.status !== "completed" ? ["（该回复未完成。）"] : [])];
}

/**
 * The turns a model may read back, each with the identifiers of the cards it used. An entry depends
 * on its own turn alone, so the prompt of the next turn repeats it byte for byte.
 */
export function historyOf(turns: readonly JudgedTurn[]): HistoryEntry[] {
  return turns.filter(readable).flatMap((judged): HistoryEntry[] => {
    const { turn } = judged;
    const cards = turn.references
      .map((r) => (r.evidence_id ? `${r.evidence_id}=${r.card_id}` : r.card_id))
      .join("、");
    const summary = [turn.tool_summary, cards && `（相关分析 run_id：${cards}）`]
      .filter(Boolean)
      .join("\n\n");
    const said = turn.role === "user" ? [turn.content] : answered(judged);
    const content = [...said, summary].filter(Boolean).join("\n\n");
    return content ? [{ id: turn.id, summary, message: { role: turn.role, content } }] : [];
  });
}
