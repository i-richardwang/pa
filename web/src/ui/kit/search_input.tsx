import type * as React from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";

/** A picker can lock its query while saving, without moving focus out of the field. */
export function SearchInput({
  readOnly,
  onValueChange,
  ...props
}: React.ComponentProps<typeof Magpie.SearchInput> &
  Pick<React.ComponentProps<"input">, "readOnly" | "ref">): React.ReactElement {
  const input = {
    ...props,
    readOnly,
    onValueChange: (next: string) => {
      if (!readOnly) onValueChange(next);
    },
  };
  return (
    <Magpie.SearchInput
      {...input}
      className={cn("pa-search", props.className, readOnly && "[&_.cromma-clear-button]:invisible")}
    />
  );
}
