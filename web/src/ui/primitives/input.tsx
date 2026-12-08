import { Input as InputPrimitive } from "@base-ui/react/input";
import type * as React from "react";
import { cn } from "#/lib/cn";

export type InputProps = Omit<
  InputPrimitive.Props & React.RefAttributes<HTMLInputElement>,
  "size"
> & {
  size?: "sm" | "default";
  unstyled?: boolean;
};

export function Input({
  className,
  size = "default",
  unstyled = false,
  ...props
}: InputProps): React.ReactElement {
  return (
    <span
      className={
        cn(
          !unstyled &&
            "pa-focus-within relative inline-flex w-full rounded-lg border border-trans-10 bg-surface-primary text-primary transition duration-200 not-has-disabled:hover:border-trans-15 has-aria-invalid:border-negative has-disabled:bg-trans-5 in-[[data-slot=field]]:rounded-none in-[[data-slot=field]]:border-0 in-[[data-slot=field]]:bg-transparent in-[[data-slot=field]]:focus-within:ring-0 in-[[data-slot=field]]:has-disabled:bg-transparent",
          className,
        ) || undefined
      }
      data-slot="input-control"
    >
      <InputPrimitive
        className={cn(
          "h-10 w-full min-w-0 rounded-[inherit] bg-transparent px-[calc(--spacing(3)-1px)] text-sm outline-none in-[[data-slot=field]]:h-5 in-[[data-slot=field]]:px-0 [transition:background-color_5000000s_ease-in-out_0s] placeholder:text-input-placeholder disabled:text-trans-20",
          size === "sm" && "h-7 px-[calc(--spacing(2.5)-1px)] text-xs",
          props.type === "search" &&
            "[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none [&::-webkit-search-results-button]:appearance-none [&::-webkit-search-results-decoration]:appearance-none",
          props.type === "file" &&
            "text-secondary file:me-3 file:bg-transparent file:font-book file:text-primary file:text-xs",
        )}
        data-slot="input"
        {...props}
      />
    </span>
  );
}
