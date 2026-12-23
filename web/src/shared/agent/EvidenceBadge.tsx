import type { ReactElement } from "react";
import { cn } from "#/lib/cn";
import { useEvidenceLink } from "./evidence_link";

/** The mark a piece of evidence goes by, in prose, in a step and on its exhibit alike. */
export const EVIDENCE_MARK =
  "inline-flex h-4 shrink-0 items-center rounded-[5px] bg-trans-5 px-1 font-book text-3xs text-secondary leading-none tabular-nums";

/** `E1`, wherever evidence is named: hovering singles it out, clicking goes to its exhibit. */
export function EvidenceBadge({ evidenceId }: { evidenceId: string }): ReactElement {
  const { active, hover, reveal } = useEvidenceLink();
  const ref = { evidence_id: evidenceId };
  return (
    <button
      aria-label={`查看证据 ${evidenceId}`}
      className={cn(
        "pa-focus mr-px ml-0.5 cursor-pointer align-[0.1em] transition-colors hover:bg-blue-weaker hover:text-blue-strong",
        EVIDENCE_MARK,
        active?.evidence_id === evidenceId && "bg-blue-weaker text-blue-strong",
      )}
      data-citation={evidenceId}
      onBlur={() => hover(undefined)}
      onClick={(event) => reveal(ref, event.currentTarget)}
      onFocus={() => hover(ref)}
      onMouseEnter={() => hover(ref)}
      onMouseLeave={() => hover(undefined)}
      type="button"
    >
      {evidenceId}
    </button>
  );
}
