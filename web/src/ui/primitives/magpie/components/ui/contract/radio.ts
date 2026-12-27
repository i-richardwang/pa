import type { Radio } from '@base-ui/react/radio'
import type { RadioGroup } from '@base-ui/react/radio-group'

/**
 * One choice of several, in every style: Base UI's radio group, which a style only dresses, so
 * what it takes is what that takes (`value` or `defaultValue`, `onValueChange`, `disabled`,
 * `required`, a form's `name`), less what would redraw it. It is one stop for Tab, which lands
 * on the chosen Radio; the arrow keys move to the next and choose it.
 *
 * It is named by `aria-label`, `aria-labelledby`, or the Field it is the control of.
 */
export interface RadioGroupProps<Value = string>
  extends Omit<RadioGroup.Props<Value>, 'className' | 'style' | 'render'> {
  /** The Radios, laid out by the caller. */
  children: React.ReactNode
  /** How the radios inside are laid out (a column, a wrapping row, a gap) and where it sits; it draws nothing of its own. */
  className?: string | undefined
}

/**
 * One option of a RadioGroup, in every style: Base UI's radio, which takes the `value`
 * choosing it reports, and `disabled`.
 *
 * What it is called is its `children`, drawn beside the circle, and a press anywhere on the two
 * chooses it. Without them only the circle is drawn, named by `aria-label`.
 */
export interface RadioProps<Value = string>
  extends Omit<Radio.Root.Props<Value>, 'className' | 'style' | 'render' | 'children' | 'nativeButton'> {
  /** What it is called: drawn beside the circle, its accessible name, and a press on it chooses it. */
  children?: React.ReactNode | undefined
}

declare module './components' {
  interface Contract {
    Radio: RadioProps
    RadioGroup: RadioGroupProps
  }
  interface GenericComponents {
    Radio: <Value>(props: RadioProps<Value>) => React.ReactNode
    RadioGroup: <Value>(props: RadioGroupProps<Value>) => React.ReactNode
  }
}
