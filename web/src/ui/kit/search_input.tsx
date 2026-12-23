import { SearchIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { Input } from "#/ui/primitives/input";

/** Searches the options listed right below it, inside a form or a dialog. */
export function SearchInput({
  className,
  ...props
}: Omit<React.ComponentProps<typeof Input>, "size" | "type">): React.ReactElement {
  return (
    <div className="relative flex items-center">
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute start-2.5 z-10 size-3.5 text-tertiary"
      />
      <Input className={cn("ps-6", className)} size="sm" type="search" {...props} />
    </div>
  );
}
