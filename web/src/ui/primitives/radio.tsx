import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import type * as React from "react";
import { cn } from "#/lib/cn";

const RADIO =
  "pa-focus grid size-4 shrink-0 cursor-pointer place-items-center rounded-full border border-trans-15 bg-surface-primary transition-colors duration-150 hover:border-primary data-checked:border-primary data-checked:bg-surface-inverse data-disabled:cursor-not-allowed data-disabled:border-trans-10 data-disabled:bg-transparent data-disabled:hover:border-trans-10";

export function RadioGroup<Value>({
  className,
  ...props
}: RadioGroupPrimitive.Props<Value>): React.ReactElement {
  return (
    <RadioGroupPrimitive
      className={(state) =>
        cn("flex flex-col", typeof className === "function" ? className(state) : className)
      }
      data-slot="radio-group"
      {...props}
    />
  );
}

export function Radio({ className, ...props }: RadioPrimitive.Root.Props): React.ReactElement {
  return (
    <RadioPrimitive.Root
      className={(state) =>
        cn(RADIO, typeof className === "function" ? className(state) : className)
      }
      data-slot="radio"
      {...props}
    >
      <RadioPrimitive.Indicator
        className="size-1.5 rounded-full bg-inverse data-unchecked:hidden"
        data-slot="radio-indicator"
      />
    </RadioPrimitive.Root>
  );
}
