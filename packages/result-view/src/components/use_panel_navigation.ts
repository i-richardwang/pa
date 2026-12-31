import { usePageEditor } from "./CardToolbar.tsx";
import { useRef, useState } from "react";

/** A returning row may have been unmounted while an editor was open. */
export function useRowFocus() {
  const pending = useRef<string | null>(null);
  function rowRef(key: string) {
    return (item: HTMLButtonElement | null) => {
      if (!item || pending.current !== key) return;
      pending.current = null;
      item.focus();
    };
  }
  return {
    rowRef,
    restore: (key: string | null) => {
      pending.current = key;
    },
  };
}

/** Resolve live options while editing. Keep the chosen panel through dismissal,
 * even when a rerun disables it or a presentation switch removes it. */
export function usePanelNavigation<T extends { key: string; disabled?: boolean }>(
  items: readonly T[],
  disabled = false,
) {
  const [open, setOpen] = useState(false);
  usePageEditor(open);
  const [selected, enter] = useState<T | null>(null);
  const [returnKey, setReturnKey] = useState<string | null>(null);
  const { rowRef, restore } = useRowFocus();
  const current = selected && items.find((item) => item.key === selected.key);
  if (open && (disabled || (selected && (!current || current.disabled)))) setOpen(false);

  function changeOpen(next: boolean) {
    if (next) {
      if (disabled) return;
      enter(null);
      setReturnKey(null);
      restore(null);
    }
    setOpen(next);
  }
  function back() {
    if (!selected) return;
    restore(selected.key);
    setReturnKey(selected.key);
    enter(null);
  }
  // Roving menus use returnKey for their active index. Plain lists use rowRef.
  return { open, changeOpen, selected: open ? current : selected, enter, back, returnKey, rowRef };
}
