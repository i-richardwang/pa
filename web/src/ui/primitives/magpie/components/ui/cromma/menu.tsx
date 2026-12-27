import { Menu as BaseMenu } from '@base-ui/react/menu'
import { clsx } from 'clsx'

import type { MenuItemProps, MenuLinkProps, MenuProps, MenuSeparatorProps } from '../contract/menu'
import { usePopupParts } from '../contract/overlay'
import { ChevronRightGlyph } from './glyphs'
import { PopupArea } from './popup-area'

// A list of actions opened from a trigger, drawn by styles/cromma/parts/menu.css as CrommaCode's
// menus are: a raised card 4px off its trigger, its rows 36px high and lit as pills. Beyond the
// contract's rows it has what CrommaCode's menus hold: groups under a heading, settings turned on
// and off, one choice of a few, and submenus.

/** What a menu's card holds: its rows, in the area they scroll in. */
export function MenuRows({ children }: { children: React.ReactNode }) {
  return (
    <PopupArea>
      <div className="cromma-menu-rows">{children}</div>
    </PopupArea>
  )
}

/**
 * The trigger is Base UI's, drawn as the button given (`render`), so it keeps its own role,
 * name and look and is marked `data-pressed` while its menu is open, which a cromma Button reads
 * to stay pressed.
 */
export function Menu(props: MenuProps) {
  const { trigger, children, side = 'bottom', align = 'start', open, onOpenChange } = props
  const { root, popup } = usePopupParts(onOpenChange)
  return (
    <BaseMenu.Root open={open} {...root}>
      <BaseMenu.Trigger render={trigger} />
      <BaseMenu.Portal>
        <BaseMenu.Positioner side={side} align={align} sideOffset={4} className="cromma-menu-positioner">
          <BaseMenu.Popup {...popup} className="cromma-menu-surface cromma-menu">
            <MenuRows>{children}</MenuRows>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.Root>
  )
}

/** A row's icon, where it has one, then its label, wrapping whole where the row is too narrow. */
function RowContent({ icon, children }: { icon?: React.ReactNode | undefined; children: React.ReactNode }) {
  return (
    <>
      {icon && <span className="cromma-menu-icon">{icon}</span>}
      <span className="cromma-menu-label">{children}</span>
    </>
  )
}

/** One action. One that cannot be undone (`variant="danger"`) is in danger's ink, icon and all. */
export function MenuItem(props: MenuItemProps) {
  const { icon, variant = 'action', children, ...rest } = props
  return (
    <BaseMenu.Item {...rest} className={clsx('cromma-menu-item', variant === 'danger' && 'cromma-menu-item-danger')}>
      <RowContent icon={icon}>{children}</RowContent>
    </BaseMenu.Item>
  )
}

/** A row that takes the viewer elsewhere, drawn as an action is: an `<a>`, or the router's link through `render`. */
export function MenuLink(props: MenuLinkProps) {
  const { icon, children, ...rest } = props
  return (
    <BaseMenu.LinkItem closeOnClick {...rest} className="cromma-menu-item">
      <RowContent icon={icon}>{children}</RowContent>
    </BaseMenu.LinkItem>
  )
}

/** A hairline between groups of rows, in from the card's edges. */
export function MenuSeparator(props: MenuSeparatorProps) {
  return <BaseMenu.Separator {...props} className="cromma-menu-separator" />
}

/** A heading over a group, which names the group to a screen reader. */
function GroupLabel({ children }: { children: React.ReactNode }) {
  return <BaseMenu.GroupLabel className="cromma-menu-group-label">{children}</BaseMenu.GroupLabel>
}

/** Rows that belong together under a heading, Base UI's Menu.Group. */
export function MenuGroup(props: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <BaseMenu.Group className="cromma-menu-group">
      <GroupLabel>{props.label}</GroupLabel>
      {props.children}
    </BaseMenu.Group>
  )
}

/**
 * A setting turned on and off from the menu, Base UI's Menu.CheckboxItem: a `menuitemcheckbox`
 * that says whether it is checked, with a slide switch at its end, as CrommaCode's "Compact View"
 * has. The menu stays open, so several can be turned in turn.
 */
export function MenuCheckboxItem(
  props: Omit<BaseMenu.CheckboxItem.Props, 'className' | 'style' | 'render' | 'nativeButton'> & {
    icon?: React.ReactNode | undefined
    children: React.ReactNode
  },
) {
  const { icon, children, ...rest } = props
  return (
    <BaseMenu.CheckboxItem {...rest} className="cromma-menu-item">
      <RowContent icon={icon}>{children}</RowContent>
      <BaseMenu.CheckboxItemIndicator keepMounted className="cromma-menu-switch" />
    </BaseMenu.CheckboxItem>
  )
}

/**
 * One choice of a few made from the menu, Base UI's Menu.RadioGroup: `value`, `onValueChange`,
 * and its MenuRadioItems, under a heading where `label` is given.
 */
export function MenuRadioGroup(
  props: Omit<BaseMenu.RadioGroup.Props, 'className' | 'style' | 'render'> & { label?: React.ReactNode | undefined },
) {
  const { label, children, ...rest } = props
  return (
    <BaseMenu.RadioGroup {...rest} className="cromma-menu-group">
      {label && <GroupLabel>{label}</GroupLabel>}
      {children}
    </BaseMenu.RadioGroup>
  )
}

/**
 * One choice in a MenuRadioGroup, Base UI's Menu.RadioItem: a `menuitemradio` that says whether
 * it is chosen, a circle before it that is filled while it is, and its row lit. The menu stays
 * open.
 */
export function MenuRadioItem(
  props: Omit<BaseMenu.RadioItem.Props, 'className' | 'style' | 'render' | 'nativeButton'> & {
    icon?: React.ReactNode | undefined
    children: React.ReactNode
  },
) {
  const { icon, children, ...rest } = props
  return (
    <BaseMenu.RadioItem {...rest} className="cromma-menu-item">
      <BaseMenu.RadioItemIndicator keepMounted className="cromma-menu-radio" />
      <RowContent icon={icon}>{children}</RowContent>
    </BaseMenu.RadioItem>
  )
}

/**
 * A row that opens a menu of its own beside it, Base UI's Menu.SubmenuRoot: on a rest of the
 * pointer, a press, or the arrow key toward it, and closed by the one away. It shows a chevron
 * at its end, and stays lit while its menu is open, whose card laps the edge of this one by 2px
 * with its top level with the row's.
 */
export function Submenu(props: {
  /** What the row is called. */
  label: React.ReactNode
  icon?: React.ReactNode | undefined
  /** What it is set to now, before the chevron: the folder a session is in, the order of a list. */
  detail?: React.ReactNode | undefined
  disabled?: boolean | undefined
  /** The rows of the menu it opens. */
  children: React.ReactNode
}) {
  const { label, icon, detail, disabled, children } = props
  return (
    <BaseMenu.SubmenuRoot>
      <BaseMenu.SubmenuTrigger disabled={disabled} className="cromma-menu-item">
        <RowContent icon={icon}>{label}</RowContent>
        {detail && <span className="cromma-menu-detail">{detail}</span>}
        <span className="cromma-menu-chevron">
          <ChevronRightGlyph />
        </span>
      </BaseMenu.SubmenuTrigger>
      <BaseMenu.Portal>
        <BaseMenu.Positioner sideOffset={6} className="cromma-menu-positioner">
          <BaseMenu.Popup className="cromma-menu-surface cromma-menu">
            <MenuRows>{children}</MenuRows>
          </BaseMenu.Popup>
        </BaseMenu.Positioner>
      </BaseMenu.Portal>
    </BaseMenu.SubmenuRoot>
  )
}
