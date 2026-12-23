import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/** Quiet text that opens and closes the panel below it. */
export function DisclosureButton({
  open,
  panelId,
  onToggle,
  title,
  disabled,
  children,
}: {
  open: boolean;
  panelId: string;
  onToggle: () => void;
  title?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={panelId}
      title={title}
      disabled={disabled}
      onClick={onToggle}
      className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-xs text-left text-secondary text-xs hover:text-primary aria-expanded:text-primary disabled:cursor-default disabled:opacity-50 pa-focus"
    >
      {children}
      <ChevronRight
        aria-hidden="true"
        className={`size-3.5 shrink-0 text-tertiary transition-transform ${open ? "rotate-90" : ""}`}
      />
    </button>
  );
}
