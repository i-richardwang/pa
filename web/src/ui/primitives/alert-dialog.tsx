import { AlertDialog as AlertDialogPrimitive } from "@base-ui/react/alert-dialog";
import type React from "react";
import { cn } from "#/lib/cn";
import {
  DIALOG_BACKDROP_CLASS,
  OVERLAY_FOOTER_CLASS,
  dialogPopupVariants,
  dialogViewportVariants,
} from "#/ui/primitives/dialog";

export const AlertDialog: typeof AlertDialogPrimitive.Root = AlertDialogPrimitive.Root;

export function AlertDialogPopup({
  className,
  portalProps,
  ...props
}: AlertDialogPrimitive.Popup.Props & {
  portalProps?: AlertDialogPrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <AlertDialogPrimitive.Portal {...portalProps}>
      <AlertDialogPrimitive.Backdrop
        className={DIALOG_BACKDROP_CLASS}
        data-slot="alert-dialog-backdrop"
      />
      <AlertDialogPrimitive.Viewport
        className={dialogViewportVariants({ variant: "form" })}
        data-slot="alert-dialog-viewport"
      >
        <AlertDialogPrimitive.Popup
          render={(props, state) => <div {...props} inert={!state.open} />}
          className={cn(dialogPopupVariants({ variant: "form" }), "max-w-[400px]", className)}
          data-slot="alert-dialog-popup"
          {...props}
        />
      </AlertDialogPrimitive.Viewport>
    </AlertDialogPrimitive.Portal>
  );
}

export function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("flex flex-col gap-1.5 px-6 pt-5 pb-4 text-left", className)}
      data-slot="alert-dialog-header"
      {...props}
    />
  );
}

export function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(OVERLAY_FOOTER_CLASS, className)}
      data-slot="alert-dialog-footer"
      {...props}
    />
  );
}

export function AlertDialogTitle({
  className,
  ...props
}: AlertDialogPrimitive.Title.Props): React.ReactElement {
  return (
    <AlertDialogPrimitive.Title
      className={cn("font-medium text-sm leading-5", className)}
      data-slot="alert-dialog-title"
      {...props}
    />
  );
}

export function AlertDialogDescription({
  className,
  ...props
}: AlertDialogPrimitive.Description.Props): React.ReactElement {
  return (
    <AlertDialogPrimitive.Description
      className={cn("text-secondary text-xs leading-5", className)}
      data-slot="alert-dialog-description"
      {...props}
    />
  );
}

export function AlertDialogClose(props: AlertDialogPrimitive.Close.Props): React.ReactElement {
  return <AlertDialogPrimitive.Close data-slot="alert-dialog-close" {...props} />;
}
