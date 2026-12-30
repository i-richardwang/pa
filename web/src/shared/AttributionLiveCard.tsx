import type { AttributionPayload } from "@pa/kernel/protocol";
import { AttributionCard } from "@pa/result-view";
import type { ComponentProps } from "react";
import { fetchAttribution } from "#/queries";
import { isolateWorkspace } from "#/ui/index";

export function AttributionLiveCard({
  payload,
  ...options
}: {
  payload: AttributionPayload;
} & Pick<
  ComponentProps<typeof AttributionCard>,
  "embedded" | "onExplore" | "onOpenBase" | "initialDimension" | "stale"
>) {
  return (
    <AttributionCard
      {...options}
      attribution={payload}
      host={{
        isolatePreview: isolateWorkspace,
        explain: (input, signal) =>
          fetchAttribution({ run_id: payload.base_run_id, ...input }, signal),
      }}
    />
  );
}
