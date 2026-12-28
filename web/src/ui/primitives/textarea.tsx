import type React from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "./magpie/components/ui/index";

type TextareaProps = React.ComponentProps<typeof Magpie.Textarea> & { unstyled?: boolean };

export function Textarea({ className, unstyled, ...props }: TextareaProps) {
  return (
    <div className={cn("flex min-w-0", className)} data-slot="textarea-control">
      <Magpie.Textarea
        data-slot="textarea"
        className={cn(
          "field-sizing-content min-h-18 max-md:text-base",
          unstyled
            ? "rounded-none border-none bg-transparent p-0 shadow-none outline-none"
            : "pa-form-entry",
        )}
        {...props}
      />
    </div>
  );
}
