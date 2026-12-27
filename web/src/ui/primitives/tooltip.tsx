import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";
import type React from "react";

export function TooltipProvider({
  delay = 600,
  closeDelay = 0,
  ...props
}: TooltipPrimitive.Provider.Props): React.ReactElement {
  return <TooltipPrimitive.Provider closeDelay={closeDelay} delay={delay} {...props} />;
}
