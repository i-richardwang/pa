import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type React from "react";
import { cn } from "#/lib/cn";

type TableProps = React.ComponentProps<"table"> & {
  layout?: "scroll" | "list";
  render?: useRender.ComponentProps<"div">["render"];
};

/** Page lists adapt their columns to the available width and share the page scroller. */
export function ListTable({
  stack,
  ...props
}: React.ComponentProps<"table"> & {
  /** On narrow screens put the remaining detail below the name, keeping the last cell for actions. */
  stack?: boolean | "record";
}): React.ReactElement {
  return <Table {...props} layout="list" data-stack={stack || undefined} />;
}

export function Table({
  className,
  render,
  layout = "scroll",
  ...props
}: TableProps): React.ReactElement {
  const defaultProps = {
    children: (
      <table
        className={cn("w-full table-auto caption-bottom text-xs", className)}
        data-slot="table"
        {...props}
      />
    ),
    className: layout === "list" ? "pa-list-table" : "w-full overflow-x-auto overscroll-x-contain",
    "data-slot": "table-container",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, {}),
    render,
  });
}

export function TableHeader({
  className,
  ...props
}: React.ComponentProps<"thead">): React.ReactElement {
  return (
    <thead
      className={cn(
        "[&_tr]:border-gray-weaker [&_tr]:border-t-0 [&_tr]:border-b [&_tr]:hover:bg-transparent",
        className,
      )}
      data-slot="table-header"
      {...props}
    />
  );
}

export function TableBody({
  className,
  ...props
}: React.ComponentProps<"tbody">): React.ReactElement {
  return <tbody className={cn("text-sm leading-5", className)} data-slot="table-body" {...props} />;
}

export function TableRow({ className, ...props }: React.ComponentProps<"tr">): React.ReactElement {
  return (
    <tr
      className={cn(
        "group/row relative border-gray-weaker border-t hover:bg-muted focus-within:bg-muted",
        className,
      )}
      data-slot="table-row"
      {...props}
    />
  );
}

export function TableHead({ className, ...props }: React.ComponentProps<"th">): React.ReactElement {
  return (
    <th
      className={cn(
        "whitespace-nowrap p-2 text-left align-middle font-normal text-caption text-ink-2 has-[[role=checkbox]]:w-px last:has-[[role=checkbox]]:ps-0 first:has-[[role=checkbox]]:pe-0",
        className,
      )}
      data-slot="table-head"
      {...props}
    />
  );
}

export function TableCell({ className, ...props }: React.ComponentProps<"td">): React.ReactElement {
  return (
    <td
      className={cn(
        "whitespace-nowrap px-2 py-3.5 align-middle has-[[role=checkbox]]:w-px last:has-[[role=checkbox]]:ps-0 first:has-[[role=checkbox]]:pe-0",
        className,
      )}
      data-slot="table-cell"
      {...props}
    />
  );
}
