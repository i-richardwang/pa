import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { CheckIcon, MinusIcon } from "lucide-react";
import type * as React from "react";
import { useId } from "react";
import { cn } from "#/lib/cn";

const CHECKBOX =
  "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md border border-trans-10 bg-trans-5 text-white outline-none hover:border-trans-15 hover:bg-primary/7 focus-visible:outline-[1.5px] focus-visible:outline-interactive-base focus-visible:outline-offset-2 md:size-4 md:rounded-[5px] data-checked:border-trans-blue data-checked:bg-interactive-strong data-checked:shadow-checkbox data-indeterminate:border-trans-blue data-indeterminate:bg-interactive-strong data-indeterminate:shadow-checkbox data-disabled:cursor-default data-disabled:opacity-60 [&_svg]:size-4 md:[&_svg]:size-3";

export function Checkbox({
  className,
  ...props
}: CheckboxPrimitive.Root.Props): React.ReactElement {
  return (
    <CheckboxPrimitive.Root className={cn(CHECKBOX, className)} data-slot="checkbox" {...props}>
      <CheckboxPrimitive.Indicator
        className="flex items-center justify-center data-unchecked:hidden"
        data-slot="checkbox-indicator"
        render={(indicatorProps, state) => (
          <span {...indicatorProps}>{state.indeterminate ? <MinusIcon /> : <CheckIcon />}</span>
        )}
      />
    </CheckboxPrimitive.Root>
  );
}

/** A checkbox with its label beside it; a disabled one fades the label with it. */
export function CheckboxField({
  label,
  id,
  className,
  ...props
}: CheckboxPrimitive.Root.Props & { label: React.ReactNode }): React.ReactElement {
  const generated = useId();
  const controlId = id ?? generated;
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-2 text-primary [&:has([data-disabled])>label]:cursor-default [&:has([data-disabled])>label]:text-secondary",
        className,
      )}
      data-slot="checkbox-field"
    >
      <Checkbox id={controlId} {...props} />
      <label className="min-w-0 cursor-pointer pb-px" htmlFor={controlId}>
        {label}
      </label>
    </span>
  );
}
