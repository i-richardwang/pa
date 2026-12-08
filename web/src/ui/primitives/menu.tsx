import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { CheckIcon } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import {
  POPUP_GROUP_LABEL,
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

// 菜单顶部标题：标题行与其下的细分隔线，用于时间粒度等单选菜单。
export function MenuTitle({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <>
      <div className="flex shrink-0 items-center justify-between" data-slot="menu-title">
        <div className="min-h-8 min-w-0 flex-1 px-3 py-2 md:min-h-7 md:px-2.5 md:py-1.5">
          <h3 className="truncate font-medium">{children}</h3>
        </div>
      </div>
      <div aria-hidden="true" className="m-2 h-[0.5px] shrink-0 bg-trans-15 md:m-1.5" />
    </>
  );
}

export function MenuRadioGroup(props: MenuPrimitive.RadioGroup.Props): React.ReactElement {
  return <MenuPrimitive.RadioGroup data-slot="menu-radio-group" {...props} />;
}

export function MenuRadioItem({
  className,
  children,
  closeOnClick = true,
  ...props
}: MenuPrimitive.RadioItem.Props): React.ReactElement {
  return (
    <MenuPrimitive.RadioItem
      className={cn(MENU_ITEM_CLASS, className)}
      closeOnClick={closeOnClick}
      data-slot="menu-radio-item"
      {...props}
    >
      <span className="min-w-0 max-w-full flex-1 truncate">{children}</span>
      <span className="inline-flex min-h-4 min-w-4 items-center justify-center">
        <MenuPrimitive.RadioItemIndicator>
          <CheckIcon className="size-4 text-primary" />
        </MenuPrimitive.RadioItemIndicator>
      </span>
    </MenuPrimitive.RadioItem>
  );
}

export function MenuGroup(props: MenuPrimitive.Group.Props): React.ReactElement {
  return <MenuPrimitive.Group data-slot="menu-group" {...props} />;
}

export function MenuGroupLabel({
  className,
  ...props
}: MenuPrimitive.GroupLabel.Props): React.ReactElement {
  return (
    <MenuPrimitive.GroupLabel
      className={cn(POPUP_GROUP_LABEL, className)}
      data-slot="menu-group-label"
      {...props}
    />
  );
}

// 勾选项：前置图标、标题与说明，尾部空心圆在选中后变为实心勾选圆。
// 传入 unavailableReason 时该项不可选，原因代替副标题显示且保持可读，其余内容变淡。
export function MenuCheckboxItem({
  className,
  icon,
  detail,
  unavailableReason,
  disabled,
  children,
  ...props
}: MenuPrimitive.CheckboxItem.Props & {
  icon?: React.ReactNode;
  detail?: React.ReactNode;
  unavailableReason?: string;
}): React.ReactElement {
  const faded = unavailableReason ? "opacity-30" : undefined;
  return (
    <MenuPrimitive.CheckboxItem
      className={cn(MENU_ITEM_CLASS, unavailableReason && "data-disabled:opacity-100", className)}
      data-slot="menu-checkbox-item"
      disabled={disabled || Boolean(unavailableReason)}
      {...props}
    >
      {icon ? (
        <span aria-hidden="true" className={cn("flex shrink-0 items-center", faded)}>
          {icon}
        </span>
      ) : null}
      {unavailableReason ? (
        <span className="flex min-w-0 max-w-full flex-1 flex-col">
          <span className={cn("min-w-0 truncate", faded)}>{children}</span>
          <span className="text-pretty text-sm text-tertiary md:text-2xs">{unavailableReason}</span>
        </span>
      ) : detail ? (
        <span className="flex min-w-0 max-w-full flex-1 flex-col">
          <span className="min-w-0 truncate">{children}</span>
          <span className="truncate text-sm text-tertiary md:text-2xs">{detail}</span>
        </span>
      ) : (
        <span className="min-w-0 max-w-full flex-1 truncate">{children}</span>
      )}
      <span className={cn("inline-flex shrink-0 items-center justify-center self-center", faded)}>
        <svg
          aria-hidden="true"
          className="size-4 text-trans-15! group-data-checked:hidden"
          fill="none"
          viewBox="0 0 16 16"
        >
          <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <svg
          aria-hidden="true"
          className="hidden size-4 text-interactive-strong! group-data-checked:block"
          fill="none"
          viewBox="0 0 16 16"
        >
          <circle cx="8" cy="8" fill="currentColor" r="7" />
          <path
            d="m5.25 8.25 1.75 1.75 3.75-4"
            stroke="white"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.5"
          />
        </svg>
      </span>
    </MenuPrimitive.CheckboxItem>
  );
}
