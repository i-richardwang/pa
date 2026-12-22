import type { ReactElement } from "react";
import { cn } from "#/lib/cn";
import { useEvidenceLink } from "./evidence_link";

/** `[E1]`, wherever evidence is named: hovering singles it out, clicking goes to its exhibit. */
export function EvidenceBadge({
  evidenceId,
  className,
}: {
  evidenceId: string;
  className?: string;
}): ReactElement {
  const { active, hover, reveal } = useEvidenceLink();
  const ref = { evidence_id: evidenceId };
  return (
    <button
      aria-label={`查看证据 ${evidenceId}`}
      className={cn(
        "pa-focus mx-0.5 cursor-pointer rounded px-0.5 font-mono text-[0.85em] text-blue-strong tabular-nums hover:bg-trans-5 dark:text-blue-base",
        active?.evidence_id === evidenceId && "bg-trans-5",
        className,
      )}
      data-citation={evidenceId}
      onBlur={() => hover(undefined)}
      onClick={(event) => reveal(ref, event.currentTarget)}
      onFocus={() => hover(ref)}
      onMouseEnter={() => hover(ref)}
      onMouseLeave={() => hover(undefined)}
      type="button"
    >
      [{evidenceId}]
    </button>
  );
}
