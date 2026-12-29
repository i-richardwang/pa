import type { FloatingContext } from "@floating-ui/react";
import { type CSSProperties, useLayoutEffect, useState } from "react";

/** Keep only a visibly transitioning surface mounted. Closing relinquishes focus immediately. */
export function usePopupMotion({ open, placement, elements }: FloatingContext) {
  const [mounted, setMounted] = useState(open);
  const panel = elements.floating;
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    const leaving = panel?.getAnimations?.() ?? [];
    if (!leaving.length) {
      setMounted(false);
      return;
    }
    let cancelled = false;
    void Promise.allSettled(leaving.map((motion) => motion.finished)).then(() => {
      if (!cancelled) setMounted(false);
    });
    return () => {
      cancelled = true;
    };
  }, [open, mounted, panel]);
  const above = placement.startsWith("top");
  return {
    visible: open || mounted,
    style: {
      transformOrigin: `${placement.endsWith("end") ? "right" : "left"} ${above ? "bottom" : "top"}`,
      "--pa-popup-offset": above ? "4px" : "-4px",
    } as CSSProperties,
  };
}

export function usePopupSession(open: boolean) {
  // An immediate reopen interrupts the exit but must start a fresh editor draft.
  const [session, setSession] = useState({ open, id: 0 });
  if (session.open !== open) setSession({ open, id: session.id + Number(open) });
  return session.id;
}
