import type React from "react";
import { cn } from "#/lib/cn";
import { Popover, PopoverPopup, PopoverTrigger } from "#/ui/primitives/popover";

/** Words with something to say about them, told on hover and on a tap, where a tooltip never shows. */
export function Explained({
  reason,
  className,
  ...props
}: Omit<React.ComponentProps<typeof PopoverTrigger>, "openOnHover" | "className"> & {
  reason: string;
  className?: string;
}): React.ReactElement {
  return (
    <Popover>
      <PopoverTrigger
        aria-description={reason}
        className={cn(
          "pa-focus cursor-help rounded-sm underline decoration-dotted decoration-trans-25 underline-offset-4",
          className,
        )}
        openOnHover
        {...props}
      />
      <PopoverPopup className="px-3.5 py-3 text-secondary text-xs" width="medium">
        {reason}
      </PopoverPopup>
    </Popover>
  );
}
