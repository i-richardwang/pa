import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import type * as React from "react";
import { cn } from "#/lib/cn";
import {
  POPUP_LIST_PADDING,
  POPUP_MOTION,
  POPUP_ROW,
  POPUP_SURFACE,
  POPUP_WIDTH,
  type PopupWidth,
} from "#/ui/primitives/surface";

const MENU_ITEM_CLASS = cn(
  POPUP_ROW,
  "select-none hover:bg-trans-5 focus-visible:bg-trans-5 [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg]:text-secondary",
);

export const Menu: typeof MenuPrimitive.Root = MenuPrimitive.Root;

export function MenuTrigger({
  className,
  children,
  ...props
}: MenuPrimitive.Trigger.Props): React.ReactElement {
  return (
    <MenuPrimitive.Trigger className={className} data-slot="menu-trigger" {...props}>
      {children}
    </MenuPrimitive.Trigger>
  );
}

export function MenuPopup({
  children,
  className,
  width = "x-small",
  sideOffset = 4,
  align = "center",
  alignOffset,
  side = "bottom",
  anchor,
  portalProps,
  ...props
}: MenuPrimitive.Popup.Props & {
  width?: PopupWidth;
  align?: MenuPrimitive.Positioner.Props["align"];
  sideOffset?: MenuPrimitive.Positioner.Props["sideOffset"];
  alignOffset?: MenuPrimitive.Positioner.Props["alignOffset"];
  side?: MenuPrimitive.Positioner.Props["side"];
  anchor?: MenuPrimitive.Positioner.Props["anchor"];
  portalProps?: MenuPrimitive.Portal.Props;
}): React.ReactElement {
  return (
    <MenuPrimitive.Portal {...portalProps}>
      <MenuPrimitive.Positioner
        align={align}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-50"
        data-slot="menu-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          className={cn(
            "relative max-h-(--available-height) min-h-0 min-w-0",
            POPUP_SURFACE,
            POPUP_MOTION,
            POPUP_WIDTH[width],
            className,
          )}
          data-slot="menu-popup"
          {...props}
        >
          <div
            className={cn(
              "flex max-h-[min(32rem,var(--available-height,32rem))] min-h-0 w-full min-w-0 flex-col overflow-y-auto overflow-x-clip",
              POPUP_LIST_PADDING,
            )}
          >
            {children}
          </div>
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function MenuItem({ className, ...props }: MenuPrimitive.Item.Props): React.ReactElement {
  return (
    <MenuPrimitive.Item
      className={cn(MENU_ITEM_CLASS, className)}
      data-slot="menu-item"
      {...props}
    />
  );
}

export function MenuLinkItem({
  className,
  closeOnClick = true,
  ...props
}: MenuPrimitive.LinkItem.Props): React.ReactElement {
  return (
    <MenuPrimitive.LinkItem
      className={cn(MENU_ITEM_CLASS, className)}
      closeOnClick={closeOnClick}
      data-slot="menu-link-item"
      {...props}
    />
  );
}
