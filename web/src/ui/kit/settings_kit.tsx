import type * as React from "react";
import { Avatar } from "#/ui/primitives/avatar";

export function RowBadge({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <Avatar aria-hidden="true" className={className}>
      {children}
    </Avatar>
  );
}
