import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { POPUP_MOTION, POPUP_SURFACE, POPUP_WIDTH, type PopupWidth } from "#/ui/primitives/surface";
import { innermostEscape } from "./magpie/components/ui/contract/overlay";

export const Popover: typeof PopoverPrimitive.Root = ({ onOpenChange, ...props }) => (
  <PopoverPrimitive.Root {...props} onOpenChange={innermostEscape(onOpenChange)} />
);

export function PopoverTrigger({
  className,
  ...props
}: PopoverPrimitive.Trigger.Props): React.ReactElement {
  return <PopoverPrimitive.Trigger className={className} data-slot="popover-trigger" {...props} />;
}

export function PopoverPopup({
  children,
  className,
  width,
  side = "bottom",
  sideOffset = 8,
  align = "start",
  alignOffset,
  anchor,
  portalProps,
  ...props
}: PopoverPrimitive.Popup.Props & {
  width?: PopupWidth;
  side?: PopoverPrimitive.Positioner.Props["side"];
  sideOffset?: PopoverPrimitive.Positioner.Props["sideOffset"];
  align?: PopoverPrimitive.Positioner.Props["align"];
  alignOffset?: PopoverPrimitive.Positioner.Props["alignOffset"];
  anchor?: PopoverPrimitive.Positioner.Props["anchor"];
  portalProps?: PopoverPrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <PopoverPrimitive.Portal {...portalProps}>
      <PopoverPrimitive.Positioner
        align={align}
        collisionPadding={12}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-50"
        data-slot="popover-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <PopoverPrimitive.Popup
          className={cn(
            "relative max-h-(--available-height) max-w-(--available-width) min-h-0 overflow-y-auto",
            POPUP_SURFACE,
            POPUP_MOTION,
            width && POPUP_WIDTH[width],
            className,
          )}
          data-slot="popover-popup"
          {...props}
        >
          {children}
        </PopoverPrimitive.Popup>
      </PopoverPrimitive.Positioner>
    </PopoverPrimitive.Portal>
  );
}
