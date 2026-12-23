import type { CardPayload, TrustBadge } from "@pa/kernel/protocol";
import { z } from "zod";

type AgentToolStatus = "running" | "succeeded" | "failed";
export type TurnStatus = "running" | "completed" | "failed" | "cancelled";

/** One step of how an assistant turn got to its brief. Never carries tool arguments or results. */
export type TraceStep =
  | { kind: "narration"; text: string }
  | {
      kind: "tool";
      call_id: string;
      tool: string;
      title: string;
      status: AgentToolStatus;
      /** How long the call took; absent while it runs. */
      duration_ms?: number;
      /** The evidence a query produced. */
      evidence_id?: string;
      /** The proposal a write became instead of running. */
      proposal_id?: string;
    };

/** Prose cites evidence `offset` characters into its block. */
export interface CitationSpan {
  evidence_id: string;
  offset: number;
}

/** The figure of a card that a number in prose states. */
export interface EvidenceCell {
  /** Index into the card's rows; absent for its overall row. */
  row_index?: number;
  col_key: string;
  /** Which figure of the comparison it is; absent for the cell's own value. */
  comparison?: "reference_value" | "diff" | "pct_change";
}

/**
 * A number in prose, looked up in the card it cites when the turn is read. A verified one without a
 * `cell` matches that card in more than one place, or an attribution, which has none.
 */
export type VerifiedNumberSpan = { start: number; end: number } & (
  | { status: "verified"; evidence_id: string; cell?: EvidenceCell }
  | { status: "unverified" }
);

export interface ClarificationOption {
  label: string;
  /** What choosing the option asks. */
  prompt: string;
}

/** One block of what an assistant turn concludes, in reading order. */
export type BriefBlock =
  | {
      kind: "prose";
      markdown: string;
      citations: CitationSpan[];
      /** Empty while the turn streams. */
      numbers: VerifiedNumberSpan[];
    }
  | { kind: "exhibit"; evidence_id: string }
  | { kind: "proposal"; proposal_id: string }
  | { kind: "clarification"; question: string; options: ClarificationOption[] };

/** A card the model has seen, under the id it cites the card by throughout the session. */
export interface EvidenceItem {
  evidence_id: string;
  run_id: string;
  /** The card an attribution explains, for a surface that opens cards only. */
  base_run_id?: string;
  title: string;
  trust_badge: TrustBadge;
  /** Rows of a query's card, dimensions of an attribution. */
  row_count: number;
}

export type ProposalEffect = "mutate" | "destructive";
/** `expired` can no longer be confirmed: it waited too long, or its execution was interrupted. */
export type ProposalStatus = "pending" | "executing" | "executed" | "dismissed" | "expired";
export interface ProposalDetail {
  label: string;
  value: string;
}

/** A write the model asked for, which runs only once the user confirms it. */
export interface AgentProposal {
  id: string;
  turn_id: number;
  tool: string;
  effect: ProposalEffect;
  title: string;
  preview: ProposalDetail[];
  input: Record<string, unknown>;
  status: ProposalStatus;
  /** Identifiers of what the execution created or changed. */
  result?: Record<string, string>;
  /** Why the last execution failed; the proposal is then pending again. */
  error_message?: string;
  created_at: string;
  resolved_at?: string;
}

/** A next step the card of `run_id` admits, which acts on it without asking the model. */
export type LegalFollowup = { run_id: string; label: string; prompt: string } & (
  | { kind: "group_by"; group_by: string[] }
  | { kind: "compare_to"; compare_to: "yoy" | "mom" }
  | { kind: "baseline" }
  | { kind: "explain" }
);

export type AgentCard =
  | { run_id: string; unavailable: false; stale_publication?: boolean; payload: CardPayload }
  | { run_id: string; unavailable: true; reason: string };

export interface TurnError {
  code: string;
  message: string;
}

export interface AgentSessionRecord {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

/** A turn as its session shows it. The fields after `cards` belong to assistant turns. */
export interface AgentTurnView {
  id: number;
  role: "user" | "assistant";
  /** What the user wrote, or the prose of the brief. */
  content: string;
  created_at: string;
  /** The cards its brief exhibits or cites. */
  cards: AgentCard[];
  /** Nothing of the turn may be shown under the reader's current permissions. */
  redacted?: boolean;
  status?: TurnStatus;
  error?: TurnError;
  trace?: TraceStep[];
  brief?: BriefBlock[];
  evidence?: EvidenceItem[];
  proposals?: AgentProposal[];
  /** Offered on the session's last answer only. */
  followups?: LegalFollowup[];
}

export interface AgentSessionView extends AgentSessionRecord {
  turns: AgentTurnView[];
}

/** What starting a turn answers with; the turn then runs whether or not anyone follows it. */
export interface AgentTurnReceipt {
  session_id: string;
  title: string;
  turn_id: number;
  status: TurnStatus;
}

const turnId = z.int().positive();
/**
 * Parts of a conversation's answers to keep as a board, in reading order. They are named, never
 * quoted: the server reads their text and cards from the session itself.
 */
export const crystallizeBriefInput = z.strictObject({
  session_id: z.uuid(),
  title: z.string().trim().min(1).max(200),
  description: z.string().max(2000).optional(),
  preset: z.enum(["dashboard", "report"]),
  visibility: z.enum(["private", "shared"]),
  items: z
    .array(
      z.discriminatedUnion("kind", [
        z.strictObject({
          kind: z.literal("prose"),
          turn_id: turnId,
          /** Position among the blocks of the turn's brief. */
          block_index: z.int().min(0),
        }),
        z.strictObject({
          kind: z.literal("exhibit"),
          turn_id: turnId,
          evidence_id: z.string().min(1).max(20),
          save_title: z.string().trim().min(1).max(200).optional(),
          description: z.string().max(2000).optional(),
          /** How the saved view follows its data; by default as the board's preset does. */
          intent: z.enum(["live", "snapshot"]).optional(),
        }),
      ]),
    )
    .min(1)
    .max(100),
});
export type CrystallizeBriefInput = z.output<typeof crystallizeBriefInput>;

/**
 * Everything an agent turn streams to the browser; tool progress never carries arguments or SQL.
 * The text of a step is provisional until `step_classified` files it as narration of the trace or
 * as the brief, whose blocks then replace it.
 */
export type AgentEvent =
  | { type: "text_delta"; delta: string }
  | { type: "step_classified"; kind: "trace" }
  | { type: "step_classified"; kind: "brief"; blocks: BriefBlock[] }
  | {
      type: "tool_status";
      call_id: string;
      tool: string;
      title: string;
      status: AgentToolStatus;
      /** Set once the call has ended. */
      duration_ms?: number;
    }
  | { type: "evidence"; evidence_id: string; run_id: string }
  | { type: "exhibit"; evidence_id: string; card: AgentCard }
  | { type: "proposal"; proposal: AgentProposal }
  | { type: "clarification"; question: string; options: ClarificationOption[] }
  | { type: "turn_state"; turn_id: number; status: TurnStatus }
  /** The turn as its session shows it, which replaces everything streamed before. */
  | { type: "snapshot"; turn: AgentTurnView }
  | { type: "error"; code: string; message: string }
  | { type: "done"; session_id: string; run_ids: string[] };

/** An event of a followed turn; resuming after `seq` continues with the next one. */
export type AgentStreamEvent = AgentEvent & { seq?: number };
