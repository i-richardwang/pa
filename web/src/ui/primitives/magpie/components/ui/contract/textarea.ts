/**
 * Text of several lines, in every style: a `<textarea>` that takes part in the Base UI field
 * it is in as an Input does (Base UI's field control, rendered as one), so it is named by the
 * field's label or by `aria-label`, described by its hint, and marked as wrong once the field
 * finds it so. It takes what a `<textarea>` takes, less what would redraw it, and reports what
 * is typed as an Input does.
 */
export interface TextareaProps
  extends Omit<React.ComponentProps<'textarea'>, 'className' | 'style' | 'value' | 'defaultValue' | 'children'> {
  /** What it holds, where the app holds it; `defaultValue` where it does not. */
  value?: string | undefined
  defaultValue?: string | undefined
  /** What is typed into it, as it is typed. */
  onValueChange?: ((value: string) => void) | undefined
  /** How many lines tall it is drawn; given none, it is as tall as the style draws an empty one. */
  rows?: number | undefined
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

/**
 * A style's Textarea props, parted between Base UI's field control, which takes what the field
 * around it judges and keeps in step (the value and its changes, `disabled`, `id`, `name`,
 * `autoFocus`), and the `<textarea>` it renders, which takes the rest; `className` is left for
 * the style to place by.
 */
export function splitTextareaProps<Given extends TextareaProps>(props: Given) {
  const { value, defaultValue, onValueChange, disabled, id, name, autoFocus, className, ...textarea } = props
  return { control: { value, defaultValue, onValueChange, disabled, id, name, autoFocus }, textarea, className }
}

declare module './components' {
  interface Contract {
    Textarea: TextareaProps
  }
}
