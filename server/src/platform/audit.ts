import type { AuditRequest } from "../protocol/audit.ts";
import type { Principal } from "./principal.ts";

export type AuditChannel = "mcp" | "agent" | "web";
/** A call the host makes on its own, without a model or a user asking for it. */
export type AuditSource = "host_grounding";

/** How one caller action reached the server. */
export interface ActionEnvelope {
  readonly signal?: AbortSignal;
  readonly channel?: AuditChannel;
  readonly source?: AuditSource;
  /** The agent proposal the action carries out. */
  readonly proposalId?: string;
}

/** Records account actions in the same trail as analyses, without their services knowing it. */
export interface ActionAudit {
  /** Runs `run` and leaves one entry under `entry`, whether it succeeds or is refused. */
  audited<T>(
    principal: Principal,
    envelope: ActionEnvelope,
    entry: { action: string; target_id?: string },
    run: () => Promise<{ value: T; audit?: { target_id?: string; request?: AuditRequest } }>,
  ): Promise<T>;
}

/** The trail of a process that keeps none, such as an operator command. */
export const unaudited: ActionAudit = {
  audited: async (_principal, _envelope, _entry, run) => (await run()).value,
};
