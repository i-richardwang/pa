import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group";
import type * as React from "react";
import { useId } from "react";
import { cn } from "#/lib/cn";

// 单选与复选框共用同一套框体、选中色和焦点环，只是外形为圆形。
const RADIO =
  "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border border-trans-10 bg-trans-5 outline-none hover:border-trans-15 hover:bg-primary/7 focus-visible:outline-[1.5px] focus-visible:outline-interactive-base focus-visible:outline-offset-2 md:size-4 data-checked:border-trans-blue data-checked:bg-interactive-strong data-checked:shadow-checkbox data-disabled:cursor-default data-disabled:opacity-60";

// stack 逐行排列；wrap 横向排列并按宽度换行，与勾选组的间距一致。
export function RadioGroup<Value>({
  className,
  layout = "stack",
  ...props
}: RadioGroupPrimitive.Props<Value> & { layout?: "stack" | "wrap" }): React.ReactElement {
  return (
    <RadioGroupPrimitive
      className={(state) =>
        cn(
          layout === "wrap" ? "flex flex-row flex-wrap gap-x-3 gap-y-2.5" : "flex flex-col",
          typeof className === "function" ? className(state) : className,
        )
      }
      data-slot="radio-group"
      {...props}
    />
  );
}

function Radio({ className, ...props }: RadioPrimitive.Root.Props): React.ReactElement {
  return (
    <RadioPrimitive.Root
      className={(state) =>
        cn(RADIO, typeof className === "function" ? className(state) : className)
      }
      data-slot="radio"
      {...props}
    >
      <RadioPrimitive.Indicator
        className="size-2 rounded-full bg-brand-ink data-unchecked:hidden md:size-1.5"
        data-slot="radio-indicator"
      />
    </RadioPrimitive.Root>
  );
}

export function RadioField({
  label,
  id,
  className,
  ...props
}: RadioPrimitive.Root.Props & { label: React.ReactNode }): React.ReactElement {
  const generated = useId();
  const controlId = id ?? generated;
  return (
    <span
      className={cn(
        "inline-flex w-fit max-w-full items-center gap-2 rounded-md pr-1 text-primary md:rounded-[5px] [&:has([data-disabled])>label]:cursor-default [&:has([data-disabled])>label]:text-secondary",
        typeof className === "string" ? className : undefined,
      )}
      data-slot="radio-field"
    >
      <Radio id={controlId} {...props} />
      <label className="min-w-0 cursor-pointer truncate pb-px" htmlFor={controlId}>
        {label}
      </label>
    </span>
  );
}
