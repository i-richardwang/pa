import type { Popover } from '@base-ui/react/popover'

import type { Align, Side } from './placement'

/**
 * What a press opens beside its trigger, holding what a reader moves into and uses: a few
 * controls that take effect as they change, a longer explanation with a link. It is Base UI's
 * Popover, which a style dresses: to a screen reader the trigger is a button that says whether
 * it is open, and the popover a dialog named by `aria-label`. Opened, focus moves to the first
 * thing in it that takes focus; Escape, a press outside, or the trigger pressed again close it,
 * and focus returns to the trigger. The page behind stays usable while it is open. What only
 * labels something, and never holds a control, is a Tooltip.
 */
export interface PopoverProps {
  /**
   * The one button that opens it, which keeps its own role and name and is marked while the
   * popover is open: a style's Button, or a `<button>`. A component given here passes on the
   * props and the ref it is handed to the `<button>` it draws.
   */
  trigger: React.ReactElement
  /** What it holds, which sets its own width: each element a part of it, which the style sets apart from the next (a line, a gap). */
  children: React.ReactNode
  /** What it is, said by a screen reader as it opens: the dialog's name. */
  'aria-label': string
  /** `bottom` unless given. */
  side?: Side | undefined
  /** Where the style's original lines a popover up with its trigger, unless given. */
  align?: Align | undefined
  /** Whether it is open, where the app holds that; it opens and closes by itself unless given. */
  open?: boolean | undefined
  /** It was opened or closed, by its trigger, Escape or a press outside: whether it is open now. */
  onOpenChange?: Popover.Root.Props['onOpenChange'] | undefined
}

declare module './components' {
  interface Contract {
    Popover: PopoverProps
  }
}
