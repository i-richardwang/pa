import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { CheckIcon, MinusIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";

const CHECKBOX =
  "pa-focus grid size-4 shrink-0 cursor-pointer place-items-center rounded-sm border border-trans-10 bg-trans-5 text-inverse transition-colors duration-150 data-checked:border-primary data-checked:bg-surface-inverse data-disabled:cursor-not-allowed data-disabled:border-transparent data-disabled:text-trans-20 data-indeterminate:border-primary data-indeterminate:bg-surface-inverse [&_svg]:size-3";

export function Checkbox({
  className,
  ...props
}: CheckboxPrimitive.Root.Props): React.ReactElement {
  return (
    <CheckboxPrimitive.Root className={cn(CHECKBOX, className)} data-slot="checkbox" {...props}>
      <CheckboxPrimitive.Indicator
        className="grid place-items-center data-unchecked:hidden"
        data-slot="checkbox-indicator"
        render={(indicatorProps, state) => (
          <span {...indicatorProps}>{state.indeterminate ? <MinusIcon /> : <CheckIcon />}</span>
        )}
      />
    </CheckboxPrimitive.Root>
  );
}
