import type * as React from "react";
import { cn } from "#/lib/cn";

export function SheetSection({
  title,
  action,
  children,
  className,
}: {
  title?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <section className={cn("flex flex-col gap-2 rounded-md border border-trans-10 p-6", className)}>
      {title ? (
        <div className="flex items-center justify-between gap-2">
          <h4 className="font-book text-secondary text-xs">{title}</h4>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}
