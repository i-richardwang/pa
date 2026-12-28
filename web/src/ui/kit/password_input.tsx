import type React from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";

export function PasswordInput({
  className,
  ...props
}: React.ComponentProps<typeof Magpie.PasswordInput>) {
  return <Magpie.PasswordInput className={cn("pa-form-entry", className)} {...props} />;
}
