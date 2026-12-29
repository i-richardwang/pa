import { createContext, use, useLayoutEffect } from "react";
import { OverlayActivity } from "#/ui/index";

export type PageDraft = { busy: boolean; save?: () => Promise<boolean> };

// A dialog may have its own draft while the underlying editor is still dirty.
export const DraftOwner = createContext<Set<PageDraft> | null>(null);

export function usePageDraft(dirty: boolean, save?: PageDraft["save"]) {
  const drafts = use(DraftOwner);
  const activity = use(OverlayActivity);
  useLayoutEffect(() => {
    if (!drafts || activity === "closing" || (!dirty && activity !== "busy")) return;
    const draft = { save, busy: activity === "busy" };
    drafts.add(draft);
    return () => {
      drafts.delete(draft);
    };
  }, [activity, dirty, drafts, save]);
}
