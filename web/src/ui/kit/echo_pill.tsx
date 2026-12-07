import type * as React from "react";
import { cn } from "#/lib/cn";

const TONE_CLASS = {
  strong:
    "inline-flex max-w-full items-center rounded-sm bg-trans-10 px-2 font-book text-primary text-xs leading-6",
  muted:
    "inline-flex max-w-full items-center rounded-sm bg-trans-5 px-2 font-book text-secondary text-xs leading-6",
} as const;

export function EchoPill({
  label,
  tone = "strong",
  onClick,
  className,
}: {
  label: string;
  tone?: keyof typeof TONE_CLASS;
  onClick?: () => void;
  className?: string;
}): React.ReactElement {
  const shape = TONE_CLASS[tone];
  if (!onClick) {
    return <span className={cn(shape, "pointer-events-none", className)}>{label}</span>;
  }
  return (
    <button
      className={cn(shape, "pa-focus cursor-pointer", className)}
      onClick={onClick}
      type="button"
    >
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}
