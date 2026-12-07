import { XIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/ui/primitives/button";

export function FilterChip({
  remove,
  children,
}: {
  remove?: { label: string; onClick: () => void };
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex min-w-0" data-slot="filter-chip">
      <div className="flex h-10 min-w-0 select-none items-center rounded-[10px] border border-trans-10 bg-surface-control pr-1.25 text-base shadow-control transition-colors hover:not-has-disabled:border-trans-15 hover:not-has-disabled:bg-surface-control-hover has-[[data-slot=filter-chip-trigger]:focus-visible]:border-interactive-base! has-[[data-slot=filter-chip-trigger]:focus-visible]:shadow-[0_0_0_0.5px_var(--interactive-base)] md:h-7 md:rounded-[7px] md:pr-0.75 md:text-xs dark:border-trans-5 dark:hover:not-has-disabled:border-trans-10">
        {children}
        {remove ? (
          <button
            aria-label={remove.label}
            className={cn(
              "ml-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-tertiary disabled:pointer-events-none disabled:text-trans-20 md:size-4 md:hover:text-primary",
              FOCUS_RING,
            )}
            data-slot="filter-chip-remove"
            onClick={remove.onClick}
            type="button"
          >
            <XIcon aria-hidden="true" className="size-4 md:size-3" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

// 芯片外框通过按钮的 data-slot 表示键盘焦点；它须优先于弹层触发器传入的 slot。
export function FilterChipTrigger({
  icon,
  label,
  value,
  className,
  ...props
}: Omit<React.ComponentProps<"button">, "value" | "children"> & {
  icon?: React.ReactNode;
  label: React.ReactNode;
  value?: React.ReactNode;
}): React.ReactElement {
  return (
    <button
      className={cn(
        "flex h-full w-full min-w-0 grow cursor-pointer items-center justify-between rounded-sm pl-2 text-left outline-none md:pl-1.5",
        className,
      )}
      type="button"
      {...props}
      data-slot="filter-chip-trigger"
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden md:gap-1">
        {icon ? (
          <span className="shrink-0 [&_svg]:size-5 md:[&_svg]:size-4" data-slot="filter-chip-icon">
            {icon}
          </span>
        ) : null}
        <span
          className={cn(
            "min-w-0 truncate pb-px",
            icon ? "pl-0.5" : null,
            value ? "pr-2 md:pr-1.5" : "pr-1",
          )}
          data-slot="filter-chip-label"
        >
          {label}
        </span>
      </span>
      {value ? (
        <span className="flex shrink-0 items-center">
          <span
            className="inline-flex h-7 max-w-30 shrink-0 items-center justify-center overflow-hidden rounded-md bg-interactive-strong/10 px-1.5 pb-px text-blue-strong md:h-5 md:rounded-sm dark:bg-interactive-strong/15"
            data-slot="filter-chip-value"
          >
            <span className="min-w-0 truncate">{value}</span>
          </span>
        </span>
      ) : null}
    </button>
  );
}
