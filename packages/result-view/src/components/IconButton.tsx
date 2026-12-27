import type { ReactNode } from "react";
import { iconTrigger } from "./control_kit.tsx";

export function IconButton({
  label,
  onClick,
  disabled,
  retainFocus,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  retainFocus?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled && !retainFocus}
      aria-disabled={retainFocus && disabled ? true : undefined}
      onClick={disabled ? undefined : onClick}
      className={iconTrigger}
    >
      {children}
    </button>
  );
}
