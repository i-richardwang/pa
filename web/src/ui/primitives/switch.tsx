import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type * as React from "react";
import { useId } from "react";
import { cn } from "#/lib/cn";
import { InspectorRow } from "#/ui/primitives/inspector";
import { Tooltip, TooltipPopup, TooltipTrigger } from "#/ui/primitives/tooltip";

export function Switch({ className, ...props }: SwitchPrimitive.Root.Props): React.ReactElement {
  return (
    <SwitchPrimitive.Root
      className={cn(
        "group/switch inline-flex h-6 w-12 shrink-0 cursor-pointer items-center rounded-full bg-trans-5 px-[3px] outline-none transition-[background-color,box-shadow,opacity] duration-200 ease-in-out focus-visible:outline-solid focus-visible:outline-[1.5px] focus-visible:outline-interactive-base focus-visible:outline-offset-2 md:h-3.5 md:w-7.5 md:px-0.5 data-checked:bg-interactive-base not-data-disabled:data-checked:md:hover:bg-interactive-strong not-data-disabled:not-data-checked:md:hover:bg-trans-10 not-data-disabled:not-data-checked:md:shadow-[inset_0_0_2px_0_rgba(0,0,0,0.04),inset_0_-17px_14px_0_rgba(0,0,0,0.02)] not-data-disabled:not-data-checked:md:dark:shadow-[inset_0px_-17px_14px_0px_rgba(255,255,255,0.03),inset_0px_0px_2px_0px_rgba(255,255,255,0.06)] data-disabled:cursor-default data-disabled:opacity-50",
        className,
      )}
      data-slot="switch"
      {...props}
    >
      <SwitchPrimitive.Thumb
        className="pointer-events-none block h-4.5 w-6.5 transform rounded-full bg-white shadow-[1px_1px_5px_0_rgba(0,0,0,0.15)] transition-transform duration-200 ease-in-out group-data-checked/switch:translate-x-4 md:h-2.5 md:w-4 group-data-checked/switch:md:translate-x-2.5"
        data-slot="switch-thumb"
      />
    </SwitchPrimitive.Root>
  );
}

export function SwitchField({
  label,
  blocked,
  tooltip,
  id,
  disabled,
  ...props
}: SwitchPrimitive.Root.Props & {
  label: React.ReactNode;
  blocked?: React.ReactNode;
  tooltip?: React.ReactNode;
}): React.ReactElement {
  const generated = useId();
  const controlId = id ?? generated;
  const row = (
    <InspectorRow
      blocked={blocked}
      label={
        <label className={cn(!blocked && "cursor-pointer")} htmlFor={controlId}>
          {label}
        </label>
      }
    >
      <Switch disabled={disabled || Boolean(blocked)} id={controlId} {...props} />
    </InspectorRow>
  );
  if (!tooltip) return row;
  return (
    <Tooltip>
      <TooltipTrigger render={<div />}>{row}</TooltipTrigger>
      <TooltipPopup className="max-w-56" side="left">
        {tooltip}
      </TooltipPopup>
    </Tooltip>
  );
}
