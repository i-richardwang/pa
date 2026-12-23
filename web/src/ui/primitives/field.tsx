import { Field as FieldPrimitive } from "@base-ui/react/field";
import type React from "react";
import { cn } from "#/lib/cn";

// 有标签的字段自带外框，框内的输入控件去掉自己的边框；SelectTrigger 的 label 形态与此框同高。
const FIELD_BOX =
  "has-data-[slot=field-label]:min-h-14 has-data-[slot=field-label]:justify-center has-data-[slot=field-label]:rounded-lg has-data-[slot=field-label]:border has-data-[slot=field-label]:border-trans-10 has-data-[slot=field-label]:px-3 has-data-[slot=field-label]:py-[7px] has-data-[slot=field-label]:has-data-[slot=textarea-control]:py-2.5 has-data-[slot=field-label]:transition has-data-[slot=field-label]:duration-200 has-data-[slot=field-label]:not-has-disabled:hover:border-trans-15 has-data-[slot=field-label]:pa-focus-within has-data-[slot=field-label]:pa-invalid-within";

// 空着的字段里，标签站在内容的位置、用内容的字号，聚焦或有内容后让到上方。有占位示例或浏览器自动填充时一直在上方。
const RESTING =
  "in-[[data-slot=field]:not([data-filled]):has([data-slot=input]:not([placeholder],:autofill,:focus))]:translate-y-3 in-[[data-slot=field]:not([data-filled]):has([data-slot=input]:not([placeholder],:autofill,:focus))]:text-sm in-[[data-slot=field]:not([data-filled]):has([data-slot=textarea]:not([placeholder],:focus))]:text-sm";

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
        "inline-flex h-4.5 cursor-text items-center gap-2 text-2xs text-tertiary transition-[color,translate,font-size] duration-150 in-[[data-slot=field]:focus-within:not(:has([aria-invalid=true]))]:text-highlight data-disabled:opacity-64",
        RESTING,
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
      className={cn("text-negative text-2xs leading-4 [overflow-wrap:anywhere]", className)}
      data-slot="field-error"
      {...props}
    />
  );
}
