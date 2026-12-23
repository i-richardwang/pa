import { Field as FieldPrimitive } from "@base-ui/react/field";
import { mergeProps } from "@base-ui/react/merge-props";
import type * as React from "react";
import { cn } from "#/lib/cn";

type TextareaProps = React.ComponentPropsWithoutRef<"textarea"> &
  React.RefAttributes<HTMLTextAreaElement> & {
    unstyled?: boolean;
  };

export function Textarea({
  className,
  unstyled = false,
  ref,
  ...props
}: TextareaProps): React.ReactElement {
  return (
    <span
      className={
        cn(
          !unstyled &&
            "pa-focus-within pa-invalid-within relative inline-flex w-full rounded-[10px] border border-trans-10 text-primary transition duration-200 ease-in-out not-has-disabled:hover:border-trans-15 md:rounded-lg in-[[data-slot=field]:has([data-slot=field-label])]:rounded-none in-[[data-slot=field]:has([data-slot=field-label])]:border-0 in-[[data-slot=field]:has([data-slot=field-label])]:shadow-none!",
          className,
        ) || undefined
      }
      data-slot="textarea-control"
    >
      <FieldPrimitive.Control
        defaultValue={props.defaultValue}
        disabled={props.disabled}
        id={props.id}
        name={props.name}
        ref={ref}
        render={(defaultProps: React.ComponentProps<"textarea">) => (
          <textarea
            className="field-sizing-content min-h-17.5 w-full resize-none max-md:text-base rounded-[inherit] bg-transparent px-3 py-[calc(--spacing(2)-1px)] outline-none placeholder:text-input-placeholder disabled:cursor-not-allowed disabled:text-disabled disabled:placeholder:text-disabled in-[[data-slot=field]:has([data-slot=field-label])]:px-0 in-[[data-slot=field]:has([data-slot=field-label])]:py-0 md:in-[[data-slot=field]:has([data-slot=field-label])]:text-sm"
            data-slot="textarea"
            {...mergeProps(defaultProps, props)}
          />
        )}
        value={props.value}
      />
    </span>
  );
}
