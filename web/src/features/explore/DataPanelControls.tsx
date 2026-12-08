import { PlusIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { Button, Tooltip, TooltipPopup, TooltipTrigger } from "#/ui/index";

export function SectionAddButton({
  label,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { label: string }): React.ReactElement {
  return (
    <Button
      {...props}
      aria-label={label}
      className={cn("text-secondary", className)}
      size="icon-sm"
      variant="subtle"
    >
      <PlusIcon />
    </Button>
  );
}

export function RowIconAction({
  label,
  tip,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  tip: string;
  icon: React.ReactNode;
  disabled?: boolean;
  onClick: () => void;
}): React.ReactElement {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label={label}
            className="text-secondary"
            disabled={disabled}
            onClick={onClick}
            size="icon-xs"
            variant="subtle"
          />
        }
      >
        {icon}
      </TooltipTrigger>
      <TooltipPopup>{tip}</TooltipPopup>
    </Tooltip>
  );
}
