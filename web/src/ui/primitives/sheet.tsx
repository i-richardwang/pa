import { Drawer } from "@base-ui/react/drawer";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type React from "react";
import { cn } from "#/lib/cn";
import { ScrollArea } from "#/ui/primitives/scroll-area";
import { type OverlayControl, useDismissibleParts } from "./magpie/components/ui/contract/overlay";
import { CloseButton } from "./magpie/components/ui/cromma/close-button";

/** A wide Cromma sheet for tables and readers with their own heading and scrolling region. */
export function Sheet({
  children,
  header,
  initialFocus,
  contentRef,
  compact,
  ...control
}: OverlayControl & {
  children: React.ReactNode;
  header: React.ReactNode;
  initialFocus?: Drawer.Popup.Props["initialFocus"];
  compact?: boolean;
  contentRef?: React.Ref<HTMLDivElement>;
}): React.ReactElement {
  const { root, outside, popup } = useDismissibleParts(control);
  return (
    <Drawer.Root {...root} swipeDirection="right">
      <Drawer.Portal>
        <Drawer.Backdrop className="cromma-overlay-backdrop" />
        <Drawer.Viewport {...outside} className="cromma-overlay-viewport">
          <Drawer.Popup
            {...popup}
            inert={!control.open}
            aria-hidden={!control.open || undefined}
            initialFocus={initialFocus}
            className={cn(
              "cromma-overlay-card cromma-overlay-edge cromma-sheet w-[calc(100vw-12px)] text-caption",
              compact ? "max-w-md" : "sm:w-[calc(100vw-60px)] sm:max-w-3xl",
            )}
            data-slot="sheet-popup"
          >
            <div className="cromma-overlay-close">
              <Drawer.Close render={<CloseButton />} />
            </div>
            {header}
            <Drawer.Content ref={contentRef} className="cromma-overlay-content">
              {children}
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

export function SheetHeader({
  className,
  render,
  ...props
}: useRender.ComponentProps<"div">): React.ReactElement {
  const defaultProps = {
    className: cn(
      "flex flex-col gap-1.5 px-6 pt-3 pb-6 in-[[data-slot=sheet-popup]:has([data-slot=sheet-panel])]:pb-3",
      className,
    ),
    "data-slot": "sheet-header",
  };

  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(defaultProps, props),
    render,
  });
}

export function SheetTitle({ className, ...props }: Drawer.Title.Props): React.ReactElement {
  return (
    <Drawer.Title
      className={cn("pe-8 font-medium text-headline leading-6", className)}
      data-slot="sheet-title"
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: Drawer.Description.Props): React.ReactElement {
  return (
    <Drawer.Description
      className={cn("text-secondary text-xs leading-5", className)}
      data-slot="sheet-description"
      {...props}
    />
  );
}

export function SheetPanel({
  className,
  scrollFade = true,
  render,
  ...props
}: useRender.ComponentProps<"div"> & {
  scrollFade?: boolean;
}): React.ReactElement {
  const defaultProps = {
    className: cn("p-6 in-[[data-slot=sheet-popup]:has([data-slot=sheet-header])]:pt-1", className),
    "data-slot": "sheet-panel",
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
