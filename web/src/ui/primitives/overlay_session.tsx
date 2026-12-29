import { usePopupSession } from "@pa/result-view";
import { createContext, type ReactNode } from "react";
import type { OverlayControl } from "./magpie/components/ui/contract/overlay";

export const OverlayActivity = createContext<"active" | "busy" | "closing">("active");

// Keep the outgoing content for animation only. A new opening owns a fresh form.
export function OverlaySession({
  open,
  busy,
  children,
}: Pick<OverlayControl, "open" | "busy"> & { children: ReactNode }) {
  return (
    <OverlayActivity
      key={usePopupSession(open)}
      value={!open ? "closing" : busy ? "busy" : "active"}
    >
      {children}
    </OverlayActivity>
  );
}
