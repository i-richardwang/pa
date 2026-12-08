import type { ReactElement, ReactNode } from "react";
import { cn } from "#/lib/cn";

// .pa-tile-card 与 data-dontdrag 被 styles/app.css 的拖拽/缩放规则及 BoardPage 引用。
export function TileShell({
  title,
  affordance = "hover",
  actions,
  children,
}: {
  title: ReactNode;
  affordance?: "hover" | "pinned";
  actions?: ReactNode;
  children: ReactNode;
}): ReactElement {
  return (
    <div className="group relative h-full min-h-0">
      <div className="pa-tile-card flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-trans-10 bg-surface-primary">
        <header className="flex h-12 shrink-0 items-center gap-1.5 px-4">
          <span className="min-w-0 flex-1 truncate font-book text-base text-primary">{title}</span>
          {actions ? (
            <span
              className={cn(
                "flex shrink-0 items-center gap-1",
                affordance === "pinned"
                  ? null
                  : "opacity-0 transition-opacity duration-200 group-focus-within:opacity-100 group-hover:opacity-100 group-has-[[data-popup-open]]:opacity-100",
              )}
              data-dontdrag=""
            >
              {actions}
            </span>
          ) : null}
        </header>
        <div className="flex min-h-0 flex-1 flex-col px-4 pb-4">{children}</div>
      </div>
    </div>
  );
}

export const tileActionTriggerClass = "text-gray-stronger hover:text-primary";
