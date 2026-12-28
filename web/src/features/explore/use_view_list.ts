import { useLayoutEffect, useRef, useState } from "react";
import type { TabFrame } from "#/shared/assets/list_kit";

/** Each tab owns its filters and reading position even while the result takes its place. */
export function useViewList<T extends string>(
  initial: T,
  panelProps: TabFrame["panelProps"],
  visible: boolean,
  navigate: (id: string) => void,
) {
  const [keyword, onKeyword] = useState("");
  const selection = useState(initial);
  const bookmark = useRef<{ key?: string; top: number } | null>(null);
  const [source, setSource] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = opener.current;
    if (!visible || !button) return;
    // The separate title bar still owns focus until its return button is removed.
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      button.focus({ preventScroll: true });
      button.scrollIntoView?.({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [visible]);
  return {
    frame: { keyword, onKeyword, bookmark, panelProps },
    selection,
    openerFor: (id: string) => (id === source ? opener : undefined),
    open(id: string) {
      setSource(id);
      navigate(id);
    },
  };
}

export type ViewList<T extends string> = ReturnType<typeof useViewList<T>>;
