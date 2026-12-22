import type { CrystalBoxPayload } from "@pa/kernel/protocol";

export type AgentToolStatus = "running" | "succeeded" | "failed";

/** Everything an agent turn streams to the browser; tool progress never carries arguments or SQL. */
export type AgentEvent =
  | { type: "session"; session_id: string; title: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_status"; call_id: string; tool: string; title: string; status: AgentToolStatus }
  | { type: "card"; run_id: string; payload: CrystalBoxPayload }
  | { type: "error"; code: string; message: string }
  | { type: "done"; session_id?: string; run_ids: string[] };

export type AgentCard =
  | { run_id: string; unavailable: false; stale_publication?: boolean; payload: CrystalBoxPayload }
  | { run_id: string; unavailable: true; reason: string };

export interface AgentSessionRecord {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface AgentTurnRecord {
  id: number;
  role: "user" | "assistant";
  content: string;
  run_ids: string[];
  created_at: string;
}

export interface AgentTurnView extends Omit<AgentTurnRecord, "run_ids"> {
  cards: AgentCard[];
  redacted?: boolean;
}

export interface AgentSessionView extends AgentSessionRecord {
  turns: AgentTurnView[];
}
