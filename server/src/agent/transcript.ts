import { type CardPayload, isAttribution } from "@pa/kernel/protocol";
import {
  type AgentProposal,
  type AgentTurnView,
  type TurnCard,
  canReplayBriefCard,
} from "../protocol/agent.ts";
import { AgentRequestError, isCardRefused } from "./errors.ts";
import { attributionFollowups, legalFollowups } from "./followups.ts";
import { ASK_USER, parseClarification, toolArguments } from "./host_tools.ts";
import type { AgentSessionStore, StoredProposal, StoredSession, StoredTurn } from "./store.ts";

export const SESSION_LOCKED = "权限或治理策略已变更，该历史对话已锁定，请开启新对话";
export const sessionLocked = () => new AgentRequestError(403, "FORBIDDEN", SESSION_LOCKED);

/** The caller's current permissions over what a conversation recorded, for one request. */
export interface AgentContext {
  /** Role and data reach, as a session records them. */
  grant: unknown;
  /** The publication queries read by default. */
  publication_version: string;
  /** Whether the grant is at least the one a session recorded. */
  covers: (recorded: string) => boolean;
  /** Refuses a card the caller is no longer authorized for; `stale` marks an earlier publication. */
  resolveCard: (id: string) => Promise<{ payload: CardPayload; stale: boolean }>;
  /** A metric as one of its versions has it, where the caller may use that version. */
  metricAt: (id: string, version: string) => { title: string } | undefined;
}

/** A session its reader may read in full, with every card it depends on. */
export interface AdmittedSession {
  turns: StoredTurn[];
  cards: ReadonlyMap<string, CardPayload>;
  proposals: StoredProposal[];
}

/**
 * The single boundary between what a session stored and what anyone may read of it, a person or a
 * model. It opens whole or not at all: the caller must hold the grant it recorded, role included, and every card
 * any turn depends on, shown or not, must still resolve under the current policy.
 */
export async function admitSession(
  store: AgentSessionStore,
  userId: string,
  session: StoredSession,
  live: AgentContext,
): Promise<AdmittedSession | undefined> {
  if (!live.covers(session.grant_json)) return undefined;
  const turns = store.turns(userId, session.id);
  const cards = new Map<string, CardPayload>();
  try {
    for (const { card_id } of turns.flatMap((t) => t.references))
      cards.set(card_id, (await live.resolveCard(card_id)).payload);
  } catch (error) {
    if (isCardRefused(error)) return undefined;
    throw error;
  }
  return { turns, cards, proposals: store.proposals(userId, session.id) };
}

export const turnCard = (payload: CardPayload, records?: TurnCard["records"]): TurnCard => ({
  ...(records && { records }),
  run_id: payload.run_id,
  ...(!canReplayBriefCard(payload) && { view_unsupported: true as const }),
  title: payload.title,
  trust_badge: payload.trust_badge,
  ...(isAttribution(payload)
    ? { base_run_id: payload.base_run_id, row_count: payload.dimensions.length }
    : { row_count: payload.rows.length }),
});

export const presentedCards = (turn: StoredTurn, { cards }: AdmittedSession) =>
  turn.references.flatMap(({ card_id, presented, records }) => {
    const payload = presented && cards.get(card_id);
    return payload ? [{ payload, records }] : [];
  });

/**
 * The question a finished turn ended with, which its last call holds. A turn may also end on a call
 * the host refused, so what the host accepts is asked of it again: a valid question, on its own.
 */
function clarificationOf({ status, messages = [] }: StoredTurn) {
  const last = messages.findLast((m) => m.role === "assistant");
  const [call, ...others] = (last?.role === "assistant" && last.tool_calls) || [];
  if (status !== "completed" || call?.name !== ASK_USER.name || others.length) return undefined;
  const parsed = parseClarification(toolArguments(call.arguments));
  return parsed.ok ? parsed.clarification : undefined;
}

/** A turn as its session shows it. */
export function turnView(
  turn: StoredTurn,
  session: AdmittedSession,
  proposals: readonly AgentProposal[],
): AgentTurnView {
  const { id, role, content, created_at, status, error, trace } = turn;
  if (role === "user")
    return {
      id,
      role,
      content,
      created_at,
      ...(turn.attachments?.length && { attachments: turn.attachments }),
    };
  const shown = presentedCards(turn, session);
  const main = shown.at(-1)?.payload;
  const clarification = clarificationOf(turn);
  const explained = ({ run_id }: CardPayload) =>
    shown.some(({ payload }) => isAttribution(payload) && payload.base_run_id === run_id);
  const baseOf = (card: CardPayload) => {
    if (!isAttribution(card)) return undefined;
    const target = session.cards.get(card.base_run_id);
    return target && !isAttribution(target) ? target : undefined;
  };
  return {
    id,
    role,
    content,
    created_at,
    status,
    ...(error && { error }),
    trace,
    cards: shown.map(({ payload, records }) => turnCard(payload, records)),
    proposals: proposals.filter((p) => p.turn_id === id),
    ...(clarification && { clarification }),
    ...(turn === session.turns.at(-1) &&
      status === "completed" &&
      main && {
        followups: isAttribution(main)
          ? attributionFollowups(main, baseOf(main))
          : legalFollowups(main, explained(main)),
      }),
  };
}
