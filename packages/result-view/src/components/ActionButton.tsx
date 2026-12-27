import type { ReactNode } from "react";

import { iconTrigger } from "./control_kit.tsx";

export interface Disclosure {
  open: boolean;
  panelId: string;
}

/** An action of the card. */
export function ActionButton({
  label,
  icon,
  onClick,
  disabled = false,
  disclosure,
  iconOnly = false,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  iconOnly?: boolean;
  /** The panel the button opens and closes. */
  disclosure?: Disclosure;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={iconOnly ? label : undefined}
      aria-expanded={disclosure?.open}
      aria-controls={disclosure?.panelId}
      onClick={onClick}
      className={
        iconOnly
          ? iconTrigger
          : "inline-flex h-7 min-w-7 cursor-pointer items-center justify-center gap-1.5 rounded-md px-1.5 font-book text-primary text-xs hover:bg-trans-5 aria-expanded:bg-trans-5 pa-focus disabled:cursor-default disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:shrink-0"
      }
    >
      {icon}
      {iconOnly ? <span className="sr-only">{label}</span> : label}
    </button>
  );
}
