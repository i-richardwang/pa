import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type * as React from "react";
import { cn } from "#/lib/cn";

const ITEM_ACTIVE = "border-transparent bg-trans-5 text-primary hover:bg-trans-10";

const ITEM_GUIDE = "border-trans-10 text-secondary hover:border-trans-15 hover:bg-trans-5";

const ITEM_SHELL =
  "inline-flex h-6 max-w-40 items-stretch rounded-full border border-transparent text-xs transition-colors duration-150";

const ITEM_BODY =
  "pa-focus flex min-w-0 cursor-pointer items-center gap-1 px-2 text-left disabled:pointer-events-none disabled:text-trans-20";

export function NotebookCellItem({
  guide = false,
  icon,
  right,
  render,
  className,
  children,
  ...props
}: useRender.ComponentProps<"button"> & {
  guide?: boolean;
  icon?: React.ReactNode;
  right?: React.ReactNode;
}): React.ReactElement {
  const shell = cn(ITEM_SHELL, guide ? ITEM_GUIDE : ITEM_ACTIVE, className);
  const full = typeof children === "string" ? children : undefined;
  const defaultProps = {
    title: full,
    children: (
      <>
        {icon}
        {children ? <span className="min-w-0 truncate">{children}</span> : null}
      </>
    ),
    className: right ? cn(ITEM_BODY, "h-full pr-0") : cn(shell, ITEM_BODY),
    "data-slot": "notebook-cell-item",
    type: render ? undefined : ("button" as const),
  };
  const body = useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });

  if (!right) return body;
  return (
    <span className={shell} data-slot="notebook-cell-item-shell" title={full}>
      {body}
      <span className="flex items-center pr-2 pl-1 opacity-60 transition-opacity hover:opacity-100">
        {right}
      </span>
    </span>
  );
}
