import type * as React from "react";
import { useId } from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "./magpie/components/ui/index";

type CheckboxProps = React.ComponentProps<typeof Magpie.Checkbox> & { className?: string };
export function Checkbox({ className, ...props }: CheckboxProps) {
  const box = <Magpie.Checkbox data-slot="checkbox" {...props} />;
  return className ? <span className={cn("inline-flex", className)}>{box}</span> : box;
}

/** A checkbox with its label beside it; a disabled one fades the label with it. */
export function CheckboxField({
  label,
  id,
  className,
  ...props
}: CheckboxProps & { label: React.ReactNode }): React.ReactElement {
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
