import type { AttributionPayload } from "@pa/kernel/protocol";
import type { CardHost } from "../card_host.ts";
import { AttributionPanel } from "./AttributionPanel.tsx";
import { ActionFeedback, CardTitle } from "./CardHeader.tsx";

/** An attribution on a surface of its own, away from the card it explains. */
export function AttributionCard({
  attribution,
  host: { busy, feedback, explain },
}: {
  attribution: AttributionPayload;
  host: Pick<CardHost, "busy" | "feedback" | "explain">;
}) {
  return (
    <article
      aria-busy={!!busy}
      className="flex flex-col gap-3 rounded-xl border border-trans-10 bg-surface-primary p-4 text-primary"
    >
      <CardTitle title={attribution.title} badge={attribution.trust_badge} />
      <ActionFeedback feedback={feedback} />
      <AttributionPanel
        frameTitle={attribution.title}
        attribution={attribution}
        explain={explain}
      />
    </article>
  );
}
