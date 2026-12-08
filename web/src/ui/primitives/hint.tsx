import { InfoIcon } from "lucide-react";
import type React from "react";
import { cn } from "#/lib/cn";
import { Tooltip, TooltipPopup, TooltipTrigger } from "#/ui/primitives/tooltip";

export function Hint({ className, ...props }: React.ComponentProps<"p">): React.ReactElement {
  return <p className={cn("text-secondary text-2xs", className)} data-slot="hint" {...props} />;
}

export function BlockedHint({ reason }: { reason: React.ReactNode }): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            className="pa-focus flex shrink-0 cursor-help items-center text-tertiary"
            data-slot="blocked-hint"
            type="button"
          />
        }
      >
        <InfoIcon className="size-4" />
      </TooltipTrigger>
      <TooltipPopup>{reason}</TooltipPopup>
    </Tooltip>
  );
}
