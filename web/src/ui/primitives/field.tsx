import { Field as FieldPrimitive } from "@base-ui/react/field";
import type React from "react";
import { cn } from "#/lib/cn";

const FIELD_BOX =
  "has-data-[slot=field-label]:min-h-14 has-data-[slot=field-label]:justify-center has-data-[slot=field-label]:rounded-lg has-data-[slot=field-label]:border has-data-[slot=field-label]:border-trans-10 has-data-[slot=field-label]:px-3 has-data-[slot=field-label]:py-1.5 has-data-[slot=field-label]:has-data-[slot=textarea-control]:py-2.5 has-data-[slot=field-label]:transition has-data-[slot=field-label]:duration-200 has-data-[slot=field-label]:not-has-disabled:hover:border-trans-15 has-data-[slot=field-label]:pa-focus-within has-data-[slot=field-label]:has-aria-invalid:border-negative";

export function Field({ className, ...props }: FieldPrimitive.Root.Props): React.ReactElement {
  return (
    <FieldPrimitive.Root
      className={cn("flex w-full flex-col items-stretch gap-1", FIELD_BOX, className)}
      data-slot="field"
      {...props}
    />
  );
}

export function FieldLabel({
  className,
  ...props
}: FieldPrimitive.Label.Props): React.ReactElement {
  return (
    <FieldPrimitive.Label
      className={cn(
        "inline-flex cursor-text items-center gap-2 text-xs text-tertiary transition-colors duration-200 in-[[data-slot=field]:focus-within]:text-highlight data-disabled:opacity-64",
        className,
      )}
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
      className={cn("text-negative text-2xs", className)}
      data-slot="field-error"
      {...props}
    />
  );
}
