import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import { usePopupSession } from "@pa/result-view";
import { Fragment, type ComponentProps } from "react";
import { Dialog as StandardDialog } from "./magpie/components/ui/index";
import { cn } from "#/lib/cn";
import { CloseButton } from "./magpie/components/ui/cromma/close-button";
import { ScrollArea } from "#/ui/primitives/scroll-area";

import { innermostEscape } from "./magpie/components/ui/contract/overlay";

// Keep the moving portal and its focus trail. Only a new opening replaces the draft.
export function Dialog({ children, ...props }: ComponentProps<typeof StandardDialog>) {
  const session = usePopupSession(props.open);
  return (
    <StandardDialog {...props}>
      <Fragment key={session}>{children}</Fragment>
    </StandardDialog>
  );
}

export const DialogRoot: typeof DialogPrimitive.Root = ({ onOpenChange, ...props }) => (
  <DialogPrimitive.Root {...props} onOpenChange={innermostEscape(onOpenChange)} />
);

export function DialogClose(props: DialogPrimitive.Close.Props): React.ReactElement {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

export const DIALOG_BACKDROP_CLASS = "cromma-overlay-backdrop";

export const OVERLAY_FOOTER_CLASS =
  "flex shrink-0 flex-col-reverse gap-2 px-6 pt-1 pb-5 sm:flex-row sm:items-center sm:justify-end";

export const dialogViewportVariants = cva(
  "fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4",
  {
    defaultVariants: { variant: "form" },
    variants: {
      variant: {
        form: "max-sm:grid-rows-[1fr_auto] max-sm:p-0 max-sm:pt-12",
        stage: "",
      },
    },
  },
);

export const dialogPopupVariants = cva(
  "cromma-overlay-card row-start-2 max-h-full w-full min-w-0 text-caption pa-dialog",
  {
    defaultVariants: { variant: "form" },
    variants: {
      variant: {
        form: "max-w-lg max-sm:max-w-none max-sm:origin-bottom max-sm:rounded-b-none",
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
          render={(props, state) => <div {...props} inert={!state.open} />}
          className={cn(dialogPopupVariants({ variant }), className)}
          data-slot="dialog-popup"
          {...props}
        >
          {children}
          {showCloseButton && (
            <div className="cromma-overlay-close">
              <DialogPrimitive.Close render={<CloseButton />} {...closeProps} />
            </div>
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
      className={cn("flex min-h-12 shrink-0 items-center gap-2 py-2 pr-14 pl-6", className)}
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
        "line-clamp-2 min-w-0 font-medium text-headline [overflow-wrap:anywhere]",
        className,
      )}
      data-slot="dialog-title"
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
