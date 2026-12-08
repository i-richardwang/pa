import type * as React from "react";
import { cn } from "#/lib/cn";

const ALIGN = {
  start: "justify-start",
  between: "justify-between",
  end: "justify-end",
} as const;

export function Titlebar({
  align = "start",
  as: Tag = "header",
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "ref"> & {
  align?: keyof typeof ALIGN;
  as?: "header" | "div";
}): React.ReactElement {
  return (
    <Tag
      className={cn(
        "flex h-titlebar shrink-0 items-center gap-2 border-transparent border-b-0.5 px-3",
        ALIGN[align],
        className,
      )}
      data-slot="titlebar"
      {...props}
    >
      {children}
    </Tag>
  );
}
