import type React from "react";
import { cn } from "#/lib/cn";

export function Hint({ className, ...props }: React.ComponentProps<"p">): React.ReactElement {
  return <p className={cn("text-secondary text-2xs", className)} data-slot="hint" {...props} />;
}
