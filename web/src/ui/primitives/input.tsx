import type React from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "./magpie/components/ui/index";

export const INPUT_BOX = "pointer-coarse:min-h-10 pointer-coarse:text-base pa-invalid-within";

export function Input({
  className,
  size,
  ...props
}: React.ComponentProps<typeof Magpie.Input> & { size?: "sm" | "default" }) {
  return (
    <Magpie.Input
      data-slot="input"
      className={cn(INPUT_BOX, size === "sm" && "text-caption", className)}
      {...props}
    />
  );
}
