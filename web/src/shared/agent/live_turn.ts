import type {
  AgentStreamEvent,
  AgentTurnView,
  TraceStep,
  TurnCard,
} from "@pa/server/console-protocol";

/** A turn as far as it has been followed. */
export interface LiveTurn {
  sessionId: string;
  question: string;
  turn: AgentTurnView;
  /** Text of the step in progress, which is the answer unless it is filed as narration. */
  tentative: string;
  /** Last event received; following again continues after it. */
  seq: number;
}

export function beginLiveTurn(
  { session_id, turn_id }: { session_id: string; turn_id: number },
  question: string,
): LiveTurn {
  return {
    sessionId: session_id,
    question,
    turn: {
      id: turn_id,
      role: "assistant",
      content: "",
      created_at: new Date().toISOString(),
      status: "running",
      trace: [],
      cards: [],
      proposals: [],
    },
    tentative: "",
    seq: 0,
  };
}

const replaceBy = <T, K extends keyof T>(items: readonly T[] = [], item: T, key: K): T[] =>
  items.some((i) => i[key] === item[key])
    ? items.map((i) => (i[key] === item[key] ? item : i))
    : [...items, item];

/** Attaches a proposal to its step: the server announces it right after the call ends. */
function proposed(trace: readonly TraceStep[] = [], proposal_id: string): TraceStep[] {
  const last = trace.findLastIndex((s) => s.kind === "tool" && s.status === "succeeded");
  return trace.map((step, i) => (i === last ? { ...step, proposal_id } : step));
}

function folded(live: LiveTurn, event: AgentStreamEvent): LiveTurn {
  const { turn } = live;
  const { trace = [] } = turn;
  const update = (patch: Partial<AgentTurnView>, rest: Partial<LiveTurn> = {}): LiveTurn => ({
    ...live,
    ...rest,
    turn: { ...turn, ...patch },
  });
  switch (event.type) {
    case "text_delta":
      return { ...live, tentative: live.tentative + event.delta };
    case "narration": {
      const text = live.tentative.trim();
      return update(
        { trace: text ? [...trace, { kind: "narration", text }] : trace },
        { tentative: "" },
      );
    }
    case "tool_status": {
      const { call_id, tool, title, status, duration_ms } = event;
      const state = { status, ...(duration_ms !== undefined && { duration_ms }) };
      const known = trace.some((s) => s.kind === "tool" && s.call_id === call_id);
      return update({
        trace: known
          ? trace.map((s) => (s.kind === "tool" && s.call_id === call_id ? { ...s, ...state } : s))
          : [...trace, { kind: "tool", call_id, tool, title, ...state }],
      });
    }
    case "card_ref": {
      const { type: _, seq: _seq, ...card } = event;
      return update({ cards: replaceBy(turn.cards, card, "run_id") });
    }
    case "proposal":
      return update({
        trace: proposed(trace, event.proposal.id),
        proposals: replaceBy(turn.proposals, event.proposal, "id"),
      });
    case "clarification": {
      const { question, options } = event;
      return update({ clarification: { question, options } });
    }
    case "turn_state":
      return update({ status: event.status });
    case "error":
      return update({ error: { code: event.code, message: event.message } });
    case "snapshot":
      return { ...live, turn: event.turn, tentative: "" };
    // A turn its reader may no longer follow ends without a word on how.
    case "done":
      return turn.status === "running" ? update({ status: "failed" }) : live;
  }
}

/** Folds one event of the followed turn into what is on screen. */
export function applyTurnEvent(live: LiveTurn, event: AgentStreamEvent): LiveTurn {
  const next = folded(live, event);
  return event.seq === undefined ? next : { ...next, seq: event.seq };
}

/**
 * The turns of a conversation with the one being followed in its place. The stored turn takes over
 * once it has ended, since only it reflects what the user has done with the turn since.
 */
export function threadTurns(
  stored: readonly AgentTurnView[],
  live: LiveTurn | undefined,
): AgentTurnView[] {
  if (!live) return [...stored];
  const known = stored.find((t) => t.id === live.turn.id);
  if (known)
    return known.status === "running"
      ? stored.map((t) => (t === known ? live.turn : t))
      : [...stored];
  const { id, created_at } = live.turn;
  const asked: AgentTurnView = {
    id: -id,
    role: "user",
    content: live.question,
    created_at,
  };
  return [...stored, asked, live.turn];
}

export type ConversationCard = TurnCard & {
  /** When the turn that first showed it was asked. */
  at: string;
};

/** Every card a conversation shows, each once, in the order it was found. */
export function conversationCards(turns: readonly AgentTurnView[]): ConversationCard[] {
  const items = new Map<string, ConversationCard>();
  for (const { cards = [], created_at } of turns)
    for (const card of cards)
      if (!items.has(card.run_id)) items.set(card.run_id, { ...card, at: created_at });
  return [...items.values()];
}
