import type { Principal } from "./principal.ts";

export type AuditChannel = "mcp" | "agent" | "web";

/** How one caller action reached the server. */
export interface ActionEnvelope {
  readonly signal?: AbortSignal;
  readonly channel?: AuditChannel;
}

/** Records account actions in the same trail as analyses, without their services knowing it. */
export interface ActionAudit {
  /** Runs `run` and leaves one entry under `entry`, whether it succeeds or is refused. */
  audited<T>(
    principal: Principal,
    envelope: ActionEnvelope,
    entry: { action: string; target_id?: string },
    run: () => Promise<{ value: T; audit?: { target_id?: string } }>,
  ): Promise<T>;
}

/** The trail of a process that keeps none, such as an operator command. */
export const unaudited: ActionAudit = {
  audited: async (_principal, _envelope, _entry, run) => (await run()).value,
};
