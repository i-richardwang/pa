import type { ReactNode } from "react";

export interface Disclosure {
  open: boolean;
  panelId: string;
}

export function ActionButton({
  onClick,
  disabled = false,
  disclosure,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  /** The panel the button opens and closes. */
  disclosure?: Disclosure;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-expanded={disclosure?.open}
      aria-controls={disclosure?.panelId}
      onClick={onClick}
      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-trans-15 bg-surface-primary px-2.5 py-1 font-book text-primary text-2xs hover:bg-trans-5 pa-focus disabled:cursor-default disabled:opacity-50 [&_svg]:size-3.5"
    >
      {children}
    </button>
  );
}
