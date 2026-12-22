import type { CrystalBoxPayload } from "@pa/kernel/protocol";
import type { LegalFollowup } from "@pa/server/console-protocol";

/** What the surface around a conversation does with the things its briefs lead to. */
export interface BriefHost {
  /** Opens a card where its controls can be used. Edits there make new runs; the brief keeps its own. */
  inspect: (runId: string, payload?: CrystalBoxPayload) => void;
  /** Goes to a page of the console. */
  navigate: (href: string) => void;
  /** Runs a next step without asking the agent; absent where its card could not be tuned further. */
  rerun?: (followup: LegalFollowup) => Promise<unknown>;
}
