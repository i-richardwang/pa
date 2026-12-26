import type React from "react";
import { cn } from "#/lib/cn";
import { INPUT_BOX } from "#/ui/primitives/input";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";

export function PasswordInput({
  className,
  ...props
}: React.ComponentProps<typeof Magpie.PasswordInput>) {
  return <Magpie.PasswordInput className={cn(INPUT_BOX, "pr-2", className)} {...props} />;
}
