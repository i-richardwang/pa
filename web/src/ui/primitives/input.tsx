import type React from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "./magpie/components/ui/index";

export function Input({
  className,
  size,
  ...props
}: React.ComponentProps<typeof Magpie.Input> & { size?: "sm" | "default" }) {
  return (
    <Magpie.Input
      data-slot="input"
      className={cn(
        size === "sm"
          ? "text-caption pointer-coarse:min-h-10 pointer-coarse:text-base"
          : "pa-form-entry",
        className,
      )}
      {...props}
    />
  );
}
