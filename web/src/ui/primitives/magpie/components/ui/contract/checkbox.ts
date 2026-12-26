import type { Checkbox } from '@base-ui/react/checkbox'
import type { CheckboxGroup } from '@base-ui/react/checkbox-group'

/**
 * A box to tick, in every style: Base UI's checkbox, which a style only dresses, so what it
 * takes is what that takes (`checked` or `defaultChecked`, `onCheckedChange`, `indeterminate`,
 * `disabled`, `required`, a form's `name`, and, in a CheckboxGroup, its `value` or `parent`),
 * less what would redraw it.
 *
 * What it is called is its `children`, drawn beside the box, and a press anywhere on the two
 * ticks it. Without them only the box is drawn, named by `aria-label` (a row's box in a list)
 * or by the Field it is the one control of.
 */
export interface CheckboxProps
  extends Omit<Checkbox.Root.Props, 'className' | 'style' | 'render' | 'children' | 'nativeButton'> {
  /** What it is called: drawn beside the box, its accessible name, and a press on it ticks the box. */
  children?: React.ReactNode | undefined
}

/**
 * Checkboxes that answer as one, in every style: Base UI's checkbox group, which holds the
 * `value` of each box ticked inside it (`value` or `defaultValue`, `onValueChange`,
 * `disabled`). Given `allValues`, every box's value, a Checkbox inside marked `parent` ticks
 * or unticks them all, and is drawn mixed while only some are ticked.
 *
 * It is named by `aria-label`, `aria-labelledby`, or the Field it is the control of.
 */
export interface CheckboxGroupProps extends Omit<CheckboxGroup.Props, 'className' | 'style' | 'render'> {
  /** The Checkboxes, laid out by the caller among whatever else the group holds. */
  children: React.ReactNode
  /** How the boxes inside are laid out (a column, a wrapping row, a gap) and where it sits; it draws nothing of its own. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Checkbox: CheckboxProps
    CheckboxGroup: CheckboxGroupProps
  }
}
