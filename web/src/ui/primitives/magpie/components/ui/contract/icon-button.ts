import type { Button } from '@base-ui/react/button'
import type { useRender } from '@base-ui/react/use-render'

import type { Side } from './placement'

// A button shown as an icon alone, in every style: Base UI's Button, which a style dresses,
// with a tooltip (the style's Tooltip) showing its name, as an icon alone does not say what it
// does. A link in the same look is a component of its own, as a ButtonLink is beside a Button.

/** In a row or beside a line of text (`sm`), in a header or a panel's corner (`md`), on its own over what it acts on (`lg`). */
export type IconButtonSize = 'sm' | 'md' | 'lg'

/** What an icon button shows and is called, whether it acts (IconButton) or takes the viewer elsewhere (IconButtonLink). */
interface IconButtonLook {
  /** What it does: its name to a screen reader, and the words of its tooltip. */
  label: string
  /** What it shows, which it sizes. */
  icon: React.ReactNode
  /** `md` unless given. */
  size?: IconButtonSize | undefined
  /** The side its tooltip opens on: `top` unless given. */
  side?: Side | undefined
  /** The shortcut that does what it does, as its Tooltip takes it. */
  keys?: readonly string[] | undefined
  /** Where it sits in a layout (a margin), never how it looks. */
  className?: string | undefined
}

/**
 * Base UI's Button, so it takes what that takes, less what would redraw it, its content and its
 * name, which `label` decides. It does not submit the form it is in unless told to
 * (`type="submit"`). As a Button, disabled or loading it stays in the Tab order and under the
 * pointer (so its tooltip still shows), is said to be unavailable (`aria-disabled`), and a press
 * does nothing. It passes on the props and the ref it is handed, so it can be the trigger of a
 * Menu or a Popover, and is drawn pressed while what it opened is open.
 */
export interface IconButtonProps
  extends Omit<
      Button.Props,
      'className' | 'style' | 'render' | 'nativeButton' | 'focusableWhenDisabled' | 'children' | 'aria-label'
    >,
    IconButtonLook {
  /**
   * Work the press started is under way: the sign of it takes the icon's place, the button says
   * it in its name (`Labels.inProgress`), keeps the focus it had, and takes no further press.
   */
  loading?: boolean | undefined
  /**
   * It turns something on and off, and it is on: said to be pressed (`aria-pressed`), and drawn
   * so. Left out, it is a button that acts; `false` makes it a toggle that is off.
   */
  pressed?: boolean | undefined
}

/**
 * A link drawn as an IconButton: an `<a>`, or the router's link in its place (`render`), so that
 * going from page to page stays the router's. Its name and its tooltip are `label`.
 */
export interface IconButtonLinkProps
  extends Omit<useRender.ComponentProps<'a'>, 'className' | 'style' | 'children' | 'aria-label'>,
    IconButtonLook {}

declare module './components' {
  interface Contract {
    IconButton: IconButtonProps
    IconButtonLink: IconButtonLinkProps
  }
}
