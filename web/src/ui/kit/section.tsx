import type * as React from "react";
import { cn } from "#/lib/cn";

import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
export function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Magpie.Section title={title} actions={action}>
      {children}
    </Magpie.Section>
  );
}

/** Attributes of one object: a label column and what it says. Rows without a value are left out. */
export function MetaList({
  items,
  className,
}: {
  items: readonly { label: string; value: React.ReactNode }[];
  className?: string;
}): React.ReactElement {
  return (
    <dl
      className={cn(
        "grid grid-cols-[minmax(4.5rem,max-content)_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-xs leading-5",
        className,
      )}
      data-slot="meta-list"
    >
      {items
        .filter(({ value }) => value !== null && value !== undefined && value !== "")
        .map(({ label, value }) => (
          <div className="col-span-2 grid grid-cols-subgrid" key={label}>
            <dt className="text-secondary">{label}</dt>
            <dd className="min-w-0 text-primary">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** What a list row is: its name and, when it adds something, one sentence. */
export function RowTitle({
  title,
  description,
  icon,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div className={cn("flex min-w-0 items-center gap-2.5", className)} data-slot="row-title">
      {icon ? (
        <span aria-hidden="true" className="shrink-0 text-secondary [&_svg]:size-4">
          {icon}
        </span>
      ) : null}
      <div className="flex min-w-0 flex-col gap-0.5">
        {/* An opener cuts its own text; cut here too, its focus ring would lose the edges. */}
        <span className="truncate font-book text-primary text-sm has-[>button]:overflow-visible">
          {title}
        </span>
        {description ? (
          <span
            className="truncate text-secondary text-xs"
            title={typeof description === "string" ? description : undefined}
          >
            {description}
          </span>
        ) : null}
      </div>
    </div>
  );
}
