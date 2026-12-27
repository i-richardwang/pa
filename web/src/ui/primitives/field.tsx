import { Field as FieldPrimitive } from "@base-ui/react/field";
import type React from "react";
import { cn } from "#/lib/cn";

export function Field({ className, ...props }: FieldPrimitive.Root.Props): React.ReactElement {
  return (
    <FieldPrimitive.Root className={cn("cromma-field", className)} data-slot="field" {...props} />
  );
}

export function FieldLabel({
  className,
  ...props
}: FieldPrimitive.Label.Props): React.ReactElement {
  return (
    <FieldPrimitive.Label
      className={cn("cromma-field-label", className)}
      data-slot="field-label"
      {...props}
    />
  );
}

export function FieldError({
  className,
  ...props
}: FieldPrimitive.Error.Props): React.ReactElement {
  return (
    <FieldPrimitive.Error
      className={cn("cromma-field-error", className)}
      data-slot="field-error"
      {...props}
    />
  );
}
