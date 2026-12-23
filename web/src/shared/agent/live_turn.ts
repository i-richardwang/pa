import { isAttribution } from "@pa/kernel/protocol";
import type {
  AgentCard,
  AgentStreamEvent,
  AgentTurnView,
  EvidenceItem,
  TraceStep,
} from "@pa/server/console-protocol";

/** A turn as far as it has been followed. */
export interface LiveTurn {
  sessionId: string;
  question: string;
  turn: AgentTurnView;
  /** Text of the step in progress, not yet filed as narration or as the brief. */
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
      cards: [],
      status: "running",
      trace: [],
      brief: [],
      evidence: [],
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

/** Attaches what a call produced to its step: the server announces it right after the call ends. */
function produced(
  trace: readonly TraceStep[] = [],
  ids: { evidence_id?: string; proposal_id?: string },
): TraceStep[] {
  const last = trace.findLastIndex((s) => s.kind === "tool" && s.status === "succeeded");
  return trace.map((step, i) => (i === last ? { ...step, ...ids } : step));
}

function evidenceItem(
  evidence_id: string,
  { payload }: Extract<AgentCard, { unavailable: false }>,
): EvidenceItem {
  const { run_id, title, trust_badge } = payload;
  const item = { evidence_id, run_id, title, trust_badge, presented: true };
  return isAttribution(payload)
    ? { ...item, base_run_id: payload.base_run_id, row_count: payload.dimensions.length }
    : { ...item, row_count: payload.rows.length };
}

function folded(live: LiveTurn, event: AgentStreamEvent): LiveTurn {
  const { turn } = live;
  const { trace = [], evidence = [] } = turn;
  const update = (patch: Partial<AgentTurnView>, rest: Partial<LiveTurn> = {}): LiveTurn => ({
    ...live,
    ...rest,
    turn: { ...turn, ...patch },
  });
  switch (event.type) {
    case "reasoning_delta": {
      const last = trace.at(-1);
      return update({
        trace:
          last?.kind === "reasoning"
            ? [...trace.slice(0, -1), { kind: "reasoning", text: last.text + event.delta }]
            : [...trace, { kind: "reasoning", text: event.delta }],
      });
    }
    case "text_delta":
      return { ...live, tentative: live.tentative + event.delta };
    case "step_classified": {
      if (event.kind === "brief") return update({ brief: event.blocks }, { tentative: "" });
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
    case "evidence":
      return update({ trace: produced(trace, { evidence_id: event.evidence_id }) });
    case "exhibit":
      if (event.card.unavailable) return live;
      return update({
        cards: replaceBy(turn.cards, event.card, "run_id"),
        evidence: replaceBy(evidence, evidenceItem(event.evidence_id, event.card), "evidence_id"),
      });
    case "proposal":
      return update({
        trace: produced(trace, { proposal_id: event.proposal.id }),
        proposals: replaceBy(turn.proposals, event.proposal, "id"),
      });
    case "turn_state":
      return update({ status: event.status });
    case "error":
      return update({ error: { code: event.code, message: event.message } });
    case "snapshot":
      return { ...live, turn: event.turn, tentative: "" };
    // The brief already holds the clarification, and exhibits deliver their own cards.
    case "clarification":
    case "card":
    case "session":
    case "done":
      return live;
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
    cards: [],
  };
  return [...stored, asked, live.turn];
}

export type LedgerEvidence = EvidenceItem & {
  /** When the turn that first cited it was asked. */
  at: string;
};

/** Every piece of evidence a conversation may still show, each once, in the order it was found. */
export function evidenceLedger(turns: readonly AgentTurnView[]): LedgerEvidence[] {
  const items = new Map<string, LedgerEvidence>();
  for (const turn of turns)
    if (!turn.redacted)
      for (const item of turn.evidence ?? [])
        if (!items.has(item.evidence_id))
          items.set(item.evidence_id, { ...item, at: turn.created_at });
  return [...items.values()];
}
