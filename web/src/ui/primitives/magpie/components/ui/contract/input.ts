import type { Input } from '@base-ui/react/input'

/**
 * A line of text to type, in every style: Base UI's Input, which a style dresses, so it takes
 * what that takes (`value` or `defaultValue`, `onValueChange`, and an `<input>`'s own), less
 * what would redraw it. It is named by what holds it, a field's label, or by `aria-label`,
 * and inside a Base UI field takes part in it: marked as wrong once the field finds it so.
 */
export interface InputProps extends Omit<Input.Props, 'className' | 'style' | 'render' | 'size' | 'prefix'> {
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Input: InputProps
  }
}
