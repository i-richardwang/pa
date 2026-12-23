import type { ReactElement } from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/index";

export interface TurnAction {
  label: string;
  onClick: () => void;
}

/** Why a turn has no more to say, and the one thing that may be done about it. */
export function TurnNotice({
  children,
  quiet = false,
  action,
}: {
  children: string;
  /** Whether it ended as its reader asked, which is no failure. */
  quiet?: boolean;
  action?: TurnAction;
}): ReactElement {
  return (
    <div
      className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5"
      role={quiet ? "status" : "alert"}
    >
      <p className={cn("text-xs leading-6", quiet ? "text-secondary" : "text-negative")}>
        {children}
      </p>
      {action ? (
        <Button onClick={action.onClick} size="xs" variant="secondary">
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}
