import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { MenuRows } from "./magpie/components/ui/index";
import { POPUP_WIDTH, type PopupWidth } from "./surface";

export { MenuItem } from "./magpie/components/ui/index";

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
  collisionPadding,
  side = "bottom",
  anchor,
  portalProps,
  ...props
}: MenuPrimitive.Popup.Props & {
  width?: PopupWidth;
  align?: MenuPrimitive.Positioner.Props["align"];
  sideOffset?: MenuPrimitive.Positioner.Props["sideOffset"];
  collisionPadding?: MenuPrimitive.Positioner.Props["collisionPadding"];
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
        collisionPadding={collisionPadding}
        className="cromma-menu-positioner"
        data-slot="menu-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <MenuPrimitive.Popup
          className={cn("cromma-menu-surface cromma-menu", POPUP_WIDTH[width], className)}
          data-slot="menu-popup"
          {...props}
        >
          <MenuRows>{children}</MenuRows>
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

/** Icon-led choices line up with neighbouring actions. Only the current row gets a check. */
export function MenuChoice({
  icon,
  className,
  children,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.RadioItem> & { icon: React.ReactNode }) {
  return (
    <MenuPrimitive.RadioItem {...props} className={cn("cromma-menu-item", className)}>
      <span className="cromma-menu-icon">{icon}</span>
      <span className="cromma-menu-label">{children}</span>
      <MenuPrimitive.RadioItemIndicator>
        <CheckIcon aria-hidden className="size-4" />
      </MenuPrimitive.RadioItemIndicator>
    </MenuPrimitive.RadioItem>
  );
}
