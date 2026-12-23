import {
  type AttributionPayload,
  type CardPayload,
  type CardSourceMeta,
  type CrystalBoxPayload,
  isAttribution,
} from "@pa/kernel/protocol";
import type { AgentCard, AgentProposal, AgentTurnView, EvidenceItem } from "../protocol/agent.ts";
import { type Brief, citedText, composeBrief, evidenceIn, shownBlocks } from "./brief.ts";
import { attributionFollowups, legalFollowups } from "./followups.ts";
import { type EvidenceTable, verifyNumbers } from "./grounding.ts";
import type { HistoryEntry } from "./prompt.ts";
import type { AgentSessionStore, StoredSession, StoredTurn } from "./store.ts";

const CARD_UNAVAILABLE = "无法在当前权限与治理策略下验证该卡片，请重新运行分析";
const TURN_REDACTED = "你的权限或数据规则有变化，这段回答已隐藏";

/** The caller's current permissions over what a conversation recorded, for one request. */
export interface AgentContext {
  viewer: unknown;
  /** The publication queries read by default. */
  publication_version: string;
  covers: (recorded: unknown) => boolean;
  /** Refuses a card the caller is no longer authorized for; `stale` marks an earlier publication. */
  resolveCard: (id: string) => Promise<{ payload: CardPayload; stale: boolean }>;
  /** A card as a model reads it: what it leaves out, it says. */
  modelView: (payload: CrystalBoxPayload) => EvidenceTable;
  attributionView: (payload: AttributionPayload) => object;
  sources: () => readonly CardSourceMeta[];
}

export const unavailableCard = (run_id: string): AgentCard => ({
  run_id,
  unavailable: true,
  reason: CARD_UNAVAILABLE,
});

export async function agentCard(live: AgentContext, run_id: string): Promise<AgentCard> {
  try {
    const { payload, stale } = await live.resolveCard(run_id);
    return { run_id, payload, unavailable: false, ...(stale && { stale_publication: true }) };
  } catch {
    return unavailableCard(run_id);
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
export function briefOf({ content, blocks, references }: StoredTurn): Brief {
  if (blocks) return { content, blocks };
  const shown = references.findLast((r) => r.presented && r.evidence_id);
  return composeBrief(content, () => false, shown?.evidence_id);
}

export const evidenceOf = ({ turn, cards }: JudgedTurn) =>
  turn.references.flatMap(({ card_id, evidence_id }) => {
    const card = cards.get(card_id);
    return card && evidence_id ? [{ evidence_id, payload: card.payload }] : [];
  });

/** A judged turn as its session shows it. `last` marks the session's newest turn. */
export function turnView(judged: JudgedTurn, live: AgentContext, last: boolean): AgentTurnView {
  const { turn, clean, cards } = judged;
  const { id, role, created_at, status } = turn;
  const brief = role === "assistant" ? briefOf(turn) : undefined;
  const { named } = evidenceIn(brief?.blocks ?? []);
  const shown = turn.references.filter((r) => named.has(r.evidence_id ?? "")).map((r) => r.card_id);
  const view = {
    id,
    role,
    content: turn.content,
    created_at,
    cards: shown.map((run_id) => (clean && cards.get(run_id)) || unavailableCard(run_id)),
  };
  if (!brief) return view;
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
      ({ evidence_id, payload }): EvidenceItem => ({
        evidence_id,
        run_id: payload.run_id,
        title: payload.title,
        trust_badge: payload.trust_badge,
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

const readable = ({ recallable, turn }: JudgedTurn) => recallable && turn.status !== "running";

/** The figures an answer rests on, each card it names exactly as its query returned it. */
function figuresOf(judged: JudgedTurn, live: AgentContext): string {
  const { named } = evidenceIn(briefOf(judged.turn).blocks);
  return evidenceOf(judged)
    .filter((e) => named.has(e.evidence_id))
    .map(({ evidence_id, payload }) => {
      const view = isAttribution(payload) ? live.attributionView(payload) : live.modelView(payload);
      return `<evidence id="${evidence_id}">${JSON.stringify(view)}</evidence>`;
    })
    .join("\n");
}

/** An answer as the model reads it back. */
function answered({ turn }: JudgedTurn): string[] {
  const text = citedText(briefOf(turn));
  return [text, ...(text && turn.status !== "completed" ? ["（该回复未完成。）"] : [])];
}

/**
 * The turns a model may read back, each with the figures of its answer and the identifiers of the
 * cards it used. An entry depends on its own turn alone, so the prompt of the next turn repeats it
 * byte for byte.
 */
export function historyOf(turns: readonly JudgedTurn[], live: AgentContext): HistoryEntry[] {
  return turns.filter(readable).flatMap((judged): HistoryEntry[] => {
    const { turn } = judged;
    const cards = turn.references
      .map((r) => (r.evidence_id ? `${r.evidence_id}=${r.card_id}` : r.card_id))
      .join("、");
    const summary = cards && `（相关分析 run_id：${cards}）`;
    const answer = turn.role === "assistant";
    const said = answer ? answered(judged) : [turn.content];
    const content = [...said, summary].filter(Boolean).join("\n\n");
    const figures = answer ? figuresOf(judged, live) : "";
    return content
      ? [{ id: turn.id, summary, figures, message: { role: turn.role, content } }]
      : [];
  });
}
