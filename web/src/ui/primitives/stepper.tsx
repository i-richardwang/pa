import { Select as SelectPrimitive } from "@base-ui/react/select";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/ui/primitives/button";

const STEP_BUTTON_CLASS = cn(
  "flex h-6 flex-none cursor-pointer items-center rounded-md px-2 text-secondary disabled:pointer-events-none disabled:text-trans-20 md:h-auto md:rounded-sm md:hover:text-primary [&_svg]:size-4",
  FOCUS_RING,
);

function StepperDivider(): React.ReactElement {
  return <div aria-hidden="true" className="flex h-full border-trans-10 border-r" />;
}

// 前后步进夹着一个当前值，常用于时间窗口的逐期切换。
export function Stepper({
  previousLabel,
  nextLabel,
  onPrevious,
  onNext,
  previousDisabled = false,
  nextDisabled = false,
  grow = true,
  className,
  children,
}: {
  previousLabel: string;
  nextLabel: string;
  onPrevious: () => void;
  onNext: () => void;
  previousDisabled?: boolean;
  nextDisabled?: boolean;
  grow?: boolean;
  className?: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "flex h-9 items-center rounded-[10px] border border-trans-10 bg-surface-control py-1 shadow-control md:h-8 md:rounded-lg md:hover:border-trans-15 dark:border-trans-5 dark:md:hover:border-trans-10",
        grow ? "flex-1 md:max-w-60" : "flex-none",
        className,
      )}
      data-slot="stepper"
    >
      <button
        aria-label={previousLabel}
        className={STEP_BUTTON_CLASS}
        disabled={previousDisabled}
        onClick={onPrevious}
        type="button"
      >
        <ChevronLeftIcon aria-hidden="true" />
      </button>
      <StepperDivider />
      <div className="flex min-w-0 flex-1 items-center justify-center overflow-hidden px-1">
        {children}
      </div>
      <StepperDivider />
      <button
        aria-label={nextLabel}
        className={STEP_BUTTON_CLASS}
        disabled={nextDisabled}
        onClick={onNext}
        type="button"
      >
        <ChevronRightIcon aria-hidden="true" />
      </button>
    </div>
  );
}

// 步进器中部的下拉触发器：无边框、居中截断，需放在 Select 内。
export function StepperSelectTrigger({
  label,
  title,
  className,
  ...props
}: Omit<SelectPrimitive.Trigger.Props, "children"> & {
  label: string;
  title?: string;
}): React.ReactElement {
  return (
    <SelectPrimitive.Trigger
      className={cn(
        "flex w-full min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-md border-0 bg-transparent px-2 outline-none md:cursor-pointer",
        FOCUS_RING,
        className,
      )}
      data-slot="stepper-select-trigger"
      {...props}
    >
      <span className="w-full truncate pb-0.5 text-center" title={title ?? label}>
        {label}
      </span>
    </SelectPrimitive.Trigger>
  );
}
