import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { XIcon } from "lucide-react";
import type React from "react";
import { cn } from "#/lib/cn";
import { Button } from "#/ui/primitives/button";
import { ScrollArea } from "#/ui/primitives/scroll-area";

export const Dialog: typeof DialogPrimitive.Root = DialogPrimitive.Root;

export function DialogClose(props: DialogPrimitive.Close.Props): React.ReactElement {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

export const DIALOG_BACKDROP_CLASS =
  "fixed inset-0 z-50 bg-dimmer-color backdrop-grayscale transition-opacity duration-150 ease-out data-ending-style:opacity-0 data-starting-style:opacity-0";

export const OVERLAY_CLOSE_INSET_CLASS = "absolute end-2 top-2 md:end-3 md:top-3";

export const OVERLAY_FOOTER_CLASS =
  "flex shrink-0 flex-col-reverse gap-2 px-6 pt-1 pb-5 sm:flex-row sm:items-center sm:justify-end";

export function OverlayCloseButton(props: React.ComponentProps<typeof Button>): React.ReactElement {
  return <Button size="icon" variant="tertiary" {...props} />;
}

export const dialogViewportVariants = cva(
  "fixed inset-0 z-50 grid grid-rows-[1fr_auto_3fr] justify-items-center p-4",
  {
    defaultVariants: { variant: "form" },
    variants: {
      variant: {
        form: "max-sm:grid-rows-[1fr_auto] max-sm:p-0 max-sm:pt-12",
        stage: "",
        fullscreen: "grid-rows-1 p-0",
      },
    },
  },
);

export const dialogPopupVariants = cva(
  "relative row-start-2 flex max-h-full min-h-0 w-full min-w-0 origin-center flex-col rounded-3xl bg-surface-primary text-primary ring-1 ring-trans-5 opacity-[calc(1-0.1*var(--nested-dialogs))] shadow-stage outline-none transition-[scale,opacity,translate] duration-150 ease-out will-change-transform data-ending-style:opacity-0 data-starting-style:opacity-0 sm:scale-[calc(1-0.1*var(--nested-dialogs))] sm:data-ending-style:translate-y-2.5 sm:data-starting-style:translate-y-2.5",
  {
    defaultVariants: { variant: "form" },
    variants: {
      variant: {
        form: "max-w-lg max-sm:max-w-none max-sm:origin-bottom max-sm:rounded-b-none max-sm:data-ending-style:translate-y-4 max-sm:data-starting-style:translate-y-4",
        fullscreen:
          "row-start-1 h-dvh max-h-dvh w-full rounded-none bg-app-background p-3 overflow-auto sm:p-6",
        stage:
          "max-h-[min(80vh,calc(90vh-4rem))] min-h-[300px] w-[min(100%-2rem,1024px)] max-w-none overflow-hidden md:h-[min(80vh,calc(90vh-4rem))]",
      },
    },
  },
);

export function DialogPopup({
  className,
  children,
  variant = "form",
  showCloseButton = true,
  closeProps,
  portalProps,
  ...props
}: DialogPrimitive.Popup.Props &
  VariantProps<typeof dialogPopupVariants> & {
    showCloseButton?: boolean;
    closeProps?: DialogPrimitive.Close.Props;
    portalProps?: DialogPrimitive.Portal.Props;
  }): React.ReactElement {
  return (
    <DialogPrimitive.Portal {...portalProps}>
      <DialogPrimitive.Backdrop className={DIALOG_BACKDROP_CLASS} data-slot="dialog-backdrop" />
      <DialogPrimitive.Viewport
        className={dialogViewportVariants({ variant })}
        data-slot="dialog-viewport"
      >
        <DialogPrimitive.Popup
          className={cn(dialogPopupVariants({ variant }), className)}
          data-slot="dialog-popup"
          {...props}
        >
          {children}
          {showCloseButton && (
            <DialogPrimitive.Close
              aria-label="关闭"
              className={OVERLAY_CLOSE_INSET_CLASS}
              render={<OverlayCloseButton />}
              {...closeProps}
            >
              <XIcon />
            </DialogPrimitive.Close>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Viewport>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({
  className,
  children,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("flex min-h-14 shrink-0 items-center gap-2 py-2 pr-14 pl-6", className)}
      data-slot="dialog-header"
      {...props}
    >
      {children}
    </div>
  );
}

export function DialogFooter({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      OVERLAY_FOOTER_CLASS,
      // A line sets it off from a panel that has more to scroll to.
      "pt-3 [[data-overflow-y-end]~&]:shadow-[inset_0_0.5px_0_var(--color-trans-15)]",
      className,
    ),
    "data-slot": "dialog-footer",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function DialogTitle({
  className,
  ...props
}: DialogPrimitive.Title.Props): React.ReactElement {
  return (
    <DialogPrimitive.Title
      className={cn(
        "line-clamp-2 min-w-0 font-medium text-sm leading-5 [overflow-wrap:anywhere]",
        className,
      )}
      data-slot="dialog-title"
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props): React.ReactElement {
  return (
    <DialogPrimitive.Description
      className={cn("text-secondary text-xs leading-5", className)}
      data-slot="dialog-description"
      {...props}
    />
  );
}

export function DialogPanel({
  className,
  scrollFade = true,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  scrollFade?: boolean;
}): React.ReactElement {
  const defaultProps = {
    className: cn(
      "px-6 pt-2 pb-6 in-[[data-slot=dialog-popup]:has([data-slot=dialog-footer])]:pb-3",
      className,
    ),
    "data-slot": "dialog-panel",
  };

  return (
    <ScrollArea scrollFade={scrollFade}>
      {useRender({
        defaultTagName: "div",
        props: mergeProps<"div">(defaultProps, props),
        render,
      })}
    </ScrollArea>
  );
}
