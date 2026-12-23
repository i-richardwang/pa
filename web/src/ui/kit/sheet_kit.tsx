import type * as React from "react";
import { cn } from "#/lib/cn";

/** One part of a sheet or dialog, set apart from the previous one by a hairline. */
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
    <section
      className={cn(
        "flex flex-col gap-3 border-trans-10 py-5 first:pt-0 last:pb-0 not-first:border-t-0.5",
        className,
      )}
      data-slot="sheet-section"
    >
      {title ? (
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium text-primary text-sm">{title}</h3>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}
