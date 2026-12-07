import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import type * as React from "react";
import { cn } from "#/lib/cn";

// 单选与复选框共用同一套框体、选中色和焦点环，只是外形为圆形。
const RADIO =
  "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-trans-10 bg-trans-5 outline-none hover:border-trans-15 hover:bg-primary/7 focus-visible:outline-[1.5px] focus-visible:outline-interactive-base focus-visible:outline-offset-2 md:size-4 data-checked:border-trans-blue data-checked:bg-interactive-strong data-checked:shadow-checkbox data-disabled:cursor-default data-disabled:opacity-30";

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
        className="size-2 rounded-full bg-white data-unchecked:hidden md:size-1.5"
        data-slot="radio-indicator"
      />
    </RadioPrimitive.Root>
  );
}
