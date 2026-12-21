import type * as React from "react";
import { cn } from "#/lib/cn";
import { BlockedHint } from "#/ui/primitives/hint";

export function InspectorRow({
  icon,
  label,
  blocked,
  actions,
  onClick,
  actionLabel,
  children,
}: {
  icon?: React.ReactNode;
  label: React.ReactNode;
  blocked?: React.ReactNode;
  actions?: React.ReactNode;
  onClick?: () => void;
  /** 行可点击时按钮的可访问名称，说明点击做什么，如「编辑 在职人数」；默认读行内文字。 */
  actionLabel?: string;
  children?: React.ReactNode;
}): React.ReactElement {
  const box = cn(
    "flex min-h-11 min-w-0 grow items-center justify-between gap-3 rounded-md px-2 text-left text-xs md:min-h-8",
    onClick && "pa-focus cursor-pointer hover:bg-trans-5",
  );
  const name = (
    <span className="flex min-w-0 grow items-center gap-2.5">
      {icon ? (
        <span
          className="flex shrink-0 items-center text-tertiary [&_svg]:size-4"
          data-slot="inspector-row-icon"
        >
          {icon}
        </span>
      ) : null}
      <span
        className={cn("min-w-0 truncate leading-5", blocked ? "text-tertiary" : "text-secondary")}
        title={typeof label === "string" ? label : undefined}
      >
        {label}
      </span>
      {blocked ? <BlockedHint reason={blocked} /> : null}
    </span>
  );
  const value = children ? (
    <span
      className={cn(
        "flex max-w-3/5 min-w-0 items-center justify-end gap-1 py-1",
        typeof children !== "string" && "shrink-0",
      )}
    >
      {typeof children === "string" ? (
        <span className="min-w-0 truncate text-secondary text-2xs" title={children}>
          {children}
        </span>
      ) : (
        children
      )}
    </span>
  ) : null;
  const inner = onClick ? (
    <button
      aria-label={actionLabel}
      className={box}
      data-slot="inspector-row-box"
      onClick={onClick}
      type="button"
    >
      {name}
      {value}
    </button>
  ) : (
    <div className={box} data-slot="inspector-row-box">
      {name}
      {value}
    </div>
  );
  return (
    <div className="flex min-w-0 items-center gap-0.5" data-slot="inspector-row">
      {inner}
      {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
  );
}
