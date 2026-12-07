import type * as React from "react";
import { cn } from "#/lib/cn";
import { BlockedHint } from "#/ui/primitives/hint";

export const POPUP_SURFACE =
  "flex flex-col overflow-hidden rounded-[20px] bg-bg-popover text-primary shadow-popover-glow backdrop-blur-lg focus:outline-hidden md:rounded-[14px]";

export const POPUP_MOTION =
  "origin-(--transform-origin) transition-[transform,opacity,scale] duration-150 ease-out data-ending-style:scale-[0.99] data-ending-style:opacity-0 data-starting-style:scale-[0.99] data-starting-style:opacity-0";

export const POPUP_WIDTH = {
  "x-small": "w-45",
  small: "w-50",
  medium: "w-60",
  large: "w-90",
  flexible: "w-max min-w-50 max-w-190",
} as const;

export type PopupWidth = keyof typeof POPUP_WIDTH;

export const POPUP_LIST_PADDING = "p-2 md:p-1.5";

export const POPUP_ROW =
  "group flex w-full min-w-0 cursor-pointer items-center gap-2.5 border-0 bg-transparent px-3 py-2 text-left text-primary outline-none max-md:min-h-10 max-md:rounded-xl md:min-h-8 md:gap-2 md:rounded-[10px] md:px-2.5 md:py-1 data-disabled:cursor-default data-disabled:opacity-30 data-disabled:hover:bg-transparent data-highlighted:bg-trans-5";

export const POPUP_GROUP_LABEL =
  "px-3 py-2 font-book text-sm text-tertiary md:px-2.5 md:py-1.5 md:text-2xs";

export const POPUP_GROUP_DIVIDER =
  "pointer-events-none m-2.5 h-[0.5px] w-[calc(100%-1rem)] shrink-0 bg-trans-15 md:m-1.5 md:w-[calc(100%-0.75rem)]";

export function PopupSeparator(): React.ReactElement {
  return (
    <div aria-hidden="true" className="p-2 last:hidden md:p-1.5" data-slot="popup-separator">
      <div className="h-[0.5px] shrink-0 bg-trans-15" />
    </div>
  );
}

export function PopupTitle({
  blocked,
  description,
  children,
}: {
  blocked?: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <header className="min-h-8 px-3 py-2 md:min-h-7 md:px-2.5 md:py-1.5" data-slot="popup-title">
      <div className="flex min-w-0 items-center gap-1">
        <h3 className={cn("min-w-0 flex-1 truncate font-medium", blocked && "text-tertiary")}>
          {children}
        </h3>
        {blocked ? <BlockedHint reason={blocked} /> : null}
      </div>
      {description ? (
        <p className="mt-0.5 text-sm text-tertiary md:text-xs">{description}</p>
      ) : null}
    </header>
  );
}

// 分隔线贴在分组之前，首个分组自动隐藏分隔线。
export function PopupSection({
  label,
  blocked,
  children,
}: {
  label?: React.ReactNode;
  blocked?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="[&:first-child>[data-slot=popup-separator]]:hidden" data-slot="popup-section">
      <PopupSeparator />
      {label ? (
        <div className="flex min-w-0 items-center gap-1">
          <p className={cn(POPUP_GROUP_LABEL, "min-w-0 truncate")} data-slot="popup-group-label">
            {label}
          </p>
          {blocked ? <BlockedHint reason={blocked} /> : null}
        </div>
      ) : null}
      {children}
    </div>
  );
}
