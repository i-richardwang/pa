import type { Toolbar as BaseToolbar } from '@base-ui/react/toolbar'

// A few controls kept together, floating over what they act on (fit, zoom out, zoom in over a
// drawing; what to do with a selection over a list), in every style: Base UI's Toolbar, which
// a style dresses. Where it floats is the caller's. To a keyboard and a screen reader it is a
// `toolbar` named by `aria-label`; it is one stop for Tab, and the arrow keys move between its
// buttons, reaching a disabled one too, so it is found and read.

/** Base UI's Toolbar.Root, laid out in a row, so it takes what that takes, less what would redraw it. */
export interface ToolbarProps extends Omit<BaseToolbar.Root.Props, 'className' | 'style' | 'render' | 'orientation'> {
  /** What its controls act on, said by a screen reader as the toolbar's name. */
  'aria-label': string
  /** Its controls (ToolbarButton, and what the style adds), and any short text between them (a zoom's percentage). */
  children: React.ReactNode
  /** Where it sits in a layout (where it floats, a margin), never how it looks. */
  className?: string | undefined
}

/**
 * One of its buttons, shown as an icon alone: Base UI's Toolbar.Button, so it takes what that
 * takes, less what would redraw it. Its name is `label`, which a tooltip shows to a sighted
 * reader. It passes on the props and the ref it is handed, so it can be the trigger of a
 * style's Menu or Popover.
 */
export interface ToolbarButtonProps
  extends Omit<
    BaseToolbar.Button.Props,
    'className' | 'style' | 'render' | 'nativeButton' | 'focusableWhenDisabled' | 'children' | 'aria-label'
  > {
  /** What it does, its name to a screen reader and the words in its tooltip. */
  label: string
  /** What it shows, which the button sizes. */
  icon: React.ReactNode
  /** The shortcut that does what it does, as a Tooltip takes it. */
  keys?: readonly string[] | undefined
}

declare module './components' {
  interface Contract {
    Toolbar: ToolbarProps
    ToolbarButton: ToolbarButtonProps
  }
}
