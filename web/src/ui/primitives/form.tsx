import { Form as FormPrimitive } from "@base-ui/react/form";
import type React from "react";

export function Form({ className, ...props }: FormPrimitive.Props): React.ReactElement {
  return <FormPrimitive className={className} data-slot="form" {...props} />;
}

/** Why a form was turned down: between its scrolling part and its buttons, so it is always in view. */
export function FormError({ children }: { children: React.ReactNode }): React.ReactElement | null {
  if (!children) return null;
  return (
    <p
      className="shrink-0 px-6 pt-1 pb-3 text-negative text-xs leading-5 [overflow-wrap:anywhere]"
      data-slot="form-error"
      role="alert"
    >
      {children}
    </p>
  );
}
