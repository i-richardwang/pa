import type { ReactElement, ReactNode } from "react";
import { cn } from "#/lib/cn";
import { TableCell, TableRow } from "#/ui/primitives/table";

/** A row that opens on a click anywhere; `RowOpener` inside it is what the keyboard reaches. */
export function OpenRow({
  onOpen,
  children,
  className,
}: {
  onOpen: () => void;
  children: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <TableRow data-openable="" className={cn("cursor-pointer", className)} onClick={onOpen}>
      {children}
    </TableRow>
  );
}

/** The name of an `OpenRow`: its click is the row's own, so it takes no handler. */
export function RowOpener({
  children,
  ref,
  expanded,
  current,
}: {
  children: ReactNode;
  /** Set on a row that unfolds further rows in place, to whether it has. */
  expanded?: boolean;
  ref?: React.Ref<HTMLButtonElement>;
  current?: boolean;
}): ReactElement {
  return (
    <button
      ref={ref}
      aria-current={current || undefined}
      aria-expanded={expanded}
      className={cn(
        "pa-focus block max-w-full cursor-pointer truncate rounded-sm text-left @max-sm/page:line-clamp-2 @max-sm/page:whitespace-normal @max-sm/page:wrap-anywhere @max-sm/page:text-balance",
        current !== undefined && "font-normal aria-[current=true]:font-medium",
      )}
      title={typeof children === "string" ? children : undefined}
      type="button"
    >
      {children}
    </button>
  );
}

/** Controls of a row: a click on them, or in a menu they open, does not open the row. */
export function ControlCell({
  children,
  className,
}: {
  children?: ReactNode;
  className?: string;
}): ReactElement {
  return (
    <TableCell className={cn("py-0", className)} onClick={(event) => event.stopPropagation()}>
      {children}
    </TableCell>
  );
}
