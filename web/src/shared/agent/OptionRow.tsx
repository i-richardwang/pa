import { CheckIcon, CornerDownRightIcon } from "lucide-react";
import type { ReactElement } from "react";
import { Button } from "#/ui/index";
import { cn } from "#/lib/cn";

/** An answer to a clarification, marked once it was chosen. */
export function OptionRow({
  label,
  disabled = false,
  chosen = false,
  onPick,
}: {
  label: string;
  disabled?: boolean;
  /** Whether it is what the reader went on to say. */
  chosen?: boolean;
  onPick: () => void;
}): ReactElement {
  const Mark = chosen ? CheckIcon : CornerDownRightIcon;
  return (
    <Button
      variant="tertiary"
      aria-pressed={chosen || undefined}
      className={cn(
        "h-auto! min-h-9 min-w-0 w-full items-start! justify-start! gap-2.5 rounded-lg! px-2.5 py-1.5 text-left whitespace-normal! text-body text-ink leading-6 pointer-coarse:min-h-11",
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
    </Button>
  );
}
