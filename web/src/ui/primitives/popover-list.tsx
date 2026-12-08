import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { POPUP_LIST_PADDING, POPUP_ROW } from "#/ui/primitives/surface";

export function PopoverListPanel({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "flex max-h-[min(32rem,70vh)] min-h-0 flex-col overflow-y-auto overflow-x-clip",
        POPUP_LIST_PADDING,
        className,
      )}
      data-slot="popover-list-panel"
    >
      {children}
    </div>
  );
}

// 不用 inert，避免将不可选项移出无障碍树。
export function PopoverListRow({
  children,
  icon,
  detail,
  trailing,
  selected = false,
  unavailable = false,
  onClick,
  className,
  ...props
}: {
  children: React.ReactNode;
  icon?: React.ReactNode;
  detail?: React.ReactNode;
  trailing?: React.ReactNode;
  selected?: boolean;
  unavailable?: boolean;
  onClick?: () => void;
  className?: string;
} & Omit<React.ComponentProps<"button">, "onClick" | "children">): React.ReactElement {
  return (
    <button
      aria-disabled={unavailable || undefined}
      className={cn(
        POPUP_ROW,
        "shrink-0 hover:bg-trans-5 focus-visible:bg-trans-5",
        unavailable && "cursor-default opacity-30 hover:bg-transparent",
        className,
      )}
      data-slot="popover-list-row"
      onClick={unavailable ? undefined : onClick}
      type="button"
      {...props}
    >
      {icon ? (
        <span className="flex shrink-0 items-center text-secondary [&_svg]:size-4">{icon}</span>
      ) : null}
      <span className={cn("min-w-0 truncate", detail ? "flex-[1_0_auto]" : "flex-1")}>
        {children}
      </span>
      {detail ? (
        <span
          className="ml-3 min-w-0 truncate text-secondary tabular-nums"
          data-slot="popover-list-detail"
        >
          {detail}
        </span>
      ) : null}
      <span
        aria-hidden={trailing ? undefined : "true"}
        className="inline-flex size-5 shrink-0 items-center justify-center self-center md:size-4"
      >
        {trailing ?? (selected ? <CheckIcon className="size-4" /> : null)}
      </span>
    </button>
  );
}
