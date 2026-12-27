import type * as React from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "./magpie/components/ui/index";

export function RadioGroup<Value>({
  className,
  layout = "stack",
  ...props
}: React.ComponentProps<typeof Magpie.RadioGroup<Value>> & {
  layout?: "stack" | "wrap";
}): React.ReactElement {
  return (
    <Magpie.RadioGroup<Value>
      className={cn(
        layout === "wrap" ? "flex flex-wrap gap-x-3 gap-y-2.5" : "flex flex-col",
        className,
      )}
      {...props}
    />
  );
}

export function RadioField<Value>({
  label,
  className,
  ...props
}: React.ComponentProps<typeof Magpie.Radio<Value>> & {
  label: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <span className={cn("inline-flex w-fit max-w-full", className)}>
      <Magpie.Radio<Value> {...props}>{label}</Magpie.Radio>
    </span>
  );
}
