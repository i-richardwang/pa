import type * as React from "react";
import { Button, Tooltip, TooltipPopup, TooltipTrigger } from "#/ui/index";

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
            disabled={disabled}
            onClick={onClick}
            size="icon-xs"
            variant="tertiary-subtle"
          />
        }
      >
        {icon}
      </TooltipTrigger>
      <TooltipPopup>{tip}</TooltipPopup>
    </Tooltip>
  );
}
