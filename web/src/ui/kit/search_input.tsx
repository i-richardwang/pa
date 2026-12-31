import type * as React from "react";
import { clsx } from "clsx";
import { SearchInput as CrommaSearchInput } from "#/ui/primitives/magpie/components/ui/cromma/search";

/** A picker can lock its query while saving, without moving focus out of the field. */
export function SearchInput({
  readOnly,
  onValueChange,
  ...props
}: React.ComponentProps<typeof CrommaSearchInput> &
  Pick<React.ComponentProps<"input">, "readOnly" | "ref">): React.ReactElement {
  const input = {
    ...props,
    readOnly,
    onValueChange: (next: string) => {
      if (!readOnly) onValueChange(next);
    },
  };
  return (
    <CrommaSearchInput
      {...input}
      className={clsx(
        "pa-search",
        props.className,
        readOnly && "[&_.cromma-clear-button]:invisible",
      )}
    />
  );
}
