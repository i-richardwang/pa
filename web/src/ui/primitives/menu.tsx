import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { useMediaQuery } from "@base-ui/react/unstable-use-media-query";
import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { MenuItem, MenuRows, Tooltip } from "./magpie/components/ui/index";
import { POPUP_WIDTH, type PopupWidth } from "./surface";

export { MenuItem };

/** A menu fallback for actions hidden by pointer-coarse. Do not leave a hidden item in the focus order. */
export function TouchMenuItem(props: React.ComponentProps<typeof MenuItem>) {
  const touch = useMediaQuery("(pointer: coarse)", { noSsr: true });
  return touch ? <MenuItem {...props} /> : null;
}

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

/** One row of mutually exclusive menu items. Keep them in the menu's focus and Escape handling. */
export function MenuIconChoices<T extends string>({
  label,
  value,
  options,
  onValueChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; icon: React.ReactElement }[];
  onValueChange: (value: T) => void;
}) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-5 pl-3 pr-2 text-caption pointer-coarse:min-h-12">
      <span aria-hidden>{label}</span>
      <div className="cromma-track cromma-track-md self-center">
        <MenuPrimitive.RadioGroup
          aria-label={label}
          className="cromma-track-row"
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
            );
            if (!(event.target instanceof HTMLElement)) return;
            const index = items.indexOf(event.target);
            if (index < 0) return;
            event.preventDefault();
            event.stopPropagation();
            const step = event.key === "ArrowRight" ? 1 : -1;
            items[(index + step + items.length) % items.length]?.focus();
          }}
          value={value}
          onValueChange={(next) => {
            const option = options.find((item) => item.value === next);
            if (option) onValueChange(option.value);
          }}
        >
          {options.map((option) => (
            <Tooltip key={option.value} content={option.label}>
              <MenuPrimitive.RadioItem
                aria-label={option.label}
                label={option.label}
                value={option.value}
                closeOnClick={false}
                className="cromma-track-item h-7 w-9 shrink-0 px-0 text-ink-2 data-checked:text-ink data-highlighted:text-ink focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus pointer-coarse:h-9 pointer-coarse:w-10 [&_svg]:size-4"
              >
                {option.icon}
              </MenuPrimitive.RadioItem>
            </Tooltip>
          ))}
        </MenuPrimitive.RadioGroup>
      </div>
    </div>
  );
}
