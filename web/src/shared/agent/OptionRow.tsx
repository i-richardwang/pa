import { CheckIcon, CornerDownRightIcon } from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { cn } from "#/lib/cn";

/**
 * One thing the reader may say next, in the agent's words. The line itself says it; another way to
 * the same end may stand at its end, shown once the line is pointed at or focused.
 */
export function OptionRow({
  label,
  disabled = false,
  chosen = false,
  onPick,
  aside,
}: {
  label: string;
  disabled?: boolean;
  /** Whether it is what the reader went on to say. */
  chosen?: boolean;
  onPick: () => void;
  aside?: ReactNode;
}): ReactElement {
  const Mark = chosen ? CheckIcon : CornerDownRightIcon;
  return (
    <div
      className={cn(
        "group/option flex min-w-0 items-center rounded-lg",
        !disabled && "hover:bg-trans-5",
      )}
    >
      <button
        aria-pressed={chosen || undefined}
        className={cn(
          "pa-focus flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-lg px-2.5 py-1 text-left text-primary text-sm leading-6 disabled:cursor-default",
          !chosen && "disabled:text-tertiary",
        )}
        disabled={disabled}
        onClick={onPick}
        type="button"
      >
        <Mark
          aria-hidden="true"
          className={cn("mt-[5px] size-3.5 shrink-0", chosen ? "text-highlight" : "text-tertiary")}
        />
        <span className="min-w-0">{label}</span>
      </button>
      {aside ? (
        <span className="shrink-0 pr-1.5 pointer-coarse:pr-2.5 opacity-0 focus-within:opacity-100 group-hover/option:opacity-100 has-data-loading:opacity-100 pointer-coarse:opacity-100">
          {aside}
        </span>
      ) : null}
    </div>
  );
}
