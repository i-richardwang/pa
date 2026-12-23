import type { TrustBadge } from "@pa/kernel/protocol";
import { z } from "zod";

type AgentToolStatus = "running" | "succeeded" | "failed";
export type TurnStatus = "running" | "completed" | "failed" | "cancelled";

/** One step of how an assistant turn got to its answer. Never carries tool arguments or results. */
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
      /** The proposal a write became instead of running. */
      proposal_id?: string;
    };

export interface ClarificationOption {
  label: string;
  /** What choosing the option asks. */
  prompt: string;
}
/** A question the turn ended with instead of an answer. */
export interface Clarification {
  question: string;
  options: ClarificationOption[];
}

/** A card a turn shows. The browser opens its data itself, under the permissions of that moment. */
export interface TurnCard {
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

/** A turn as its session shows it. The fields after `created_at` belong to assistant turns. */
export interface AgentTurnView {
  id: number;
  role: "user" | "assistant";
  /** What the user wrote, or the answer in Markdown. */
  content: string;
  created_at: string;
  status?: TurnStatus;
  error?: TurnError;
  trace?: TraceStep[];
  cards?: TurnCard[];
  proposals?: AgentProposal[];
  clarification?: Clarification;
  /** Offered on the session's last answer only. */
  followups?: LegalFollowup[];
}

export interface AgentSessionView extends AgentSessionRecord {
  turns: AgentTurnView[];
  /** Nothing of the session may be read or continued under the reader's current permissions. */
  locked?: true;
  locked_reason?: string;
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
        z.strictObject({ kind: z.literal("prose"), turn_id: turnId }),
        z.strictObject({
          kind: z.literal("card"),
          turn_id: turnId,
          run_id: z.string().min(1).max(200),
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
 * Everything an agent turn streams to the browser; tool progress never carries arguments or SQL,
 * and a card is only named. Text is the answer unless `narration` files it under the trace.
 */
export type AgentEvent =
  | { type: "text_delta"; delta: string }
  | { type: "narration" }
  | {
      type: "tool_status";
      call_id: string;
      tool: string;
      title: string;
      status: AgentToolStatus;
      /** Set once the call has ended. */
      duration_ms?: number;
    }
  | ({ type: "card_ref" } & TurnCard)
  | { type: "proposal"; proposal: AgentProposal }
  | ({ type: "clarification" } & Clarification)
  | { type: "turn_state"; turn_id: number; status: TurnStatus }
  /** The turn as its session shows it, which replaces everything streamed before. */
  | { type: "snapshot"; turn: AgentTurnView }
  | { type: "error"; code: string; message: string }
  | { type: "done"; session_id: string };

/** An event of a followed turn; resuming after `seq` continues with the next one. */
export type AgentStreamEvent = AgentEvent & { seq?: number };
