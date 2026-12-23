import { Input as InputPrimitive } from "@base-ui/react/input";
import type * as React from "react";
import { cn } from "#/lib/cn";

type InputProps = Omit<InputPrimitive.Props & React.RefAttributes<HTMLInputElement>, "size"> & {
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
            "pa-focus-within pa-invalid-within relative inline-flex w-full border border-trans-10 text-primary transition duration-200 ease-in-out not-has-disabled:hover:border-trans-15 in-[[data-slot=field]:has([data-slot=field-label])]:rounded-none in-[[data-slot=field]:has([data-slot=field-label])]:border-0 in-[[data-slot=field]:has([data-slot=field-label])]:shadow-none!",
          !unstyled &&
            (size === "sm" ? "rounded-lg md:rounded-md" : "rounded-[10px] md:rounded-lg"),
          className,
        ) || undefined
      }
      data-slot="input-control"
    >
      <InputPrimitive
        className={cn(
          "w-full min-w-0 rounded-[inherit] bg-transparent pb-0.5 outline-none max-md:text-base in-[[data-slot=field]:has([data-slot=field-label])]:h-5! in-[[data-slot=field]:has([data-slot=field-label])]:px-0 md:in-[[data-slot=field]:has([data-slot=field-label])]:text-sm [transition:background-color_5000000s_ease-in-out_0s] placeholder:text-input-placeholder disabled:cursor-not-allowed disabled:text-disabled disabled:placeholder:text-disabled",
          // 外框的 1px 边框计入控件高度
          size === "sm"
            ? "h-[calc(--spacing(8)-2px)] px-2 md:h-[calc(--spacing(7)-2px)]"
            : "h-[calc(--spacing(12)-2px)] px-3 md:h-[calc(--spacing(10)-2px)]",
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
