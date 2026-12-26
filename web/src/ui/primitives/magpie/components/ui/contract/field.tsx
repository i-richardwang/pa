import { Field } from '@base-ui/react/field'

import { hasContent } from './content'

/**
 * A labelled control in a form, in every style: Base UI's field, which names, describes and
 * judges the one control inside it. It takes what Base UI's field takes (a form's `name`,
 * `disabled`, `validate`, when to validate), less what would redraw it and less `invalid`,
 * which `error` decides.
 *
 * It checks its control as it is left, and clears the error as soon as the value is put
 * right; a field given `validationMode` checks when that says instead. Whatever finds the
 * value wrong (the caller's `error`, the errors its form is given for its `name`, the
 * browser's constraints, `validate`), its message is shown under the control and read out as
 * the control's description, after the hint, which stays.
 */
export interface FieldProps extends Omit<Field.Root.Props, 'className' | 'style' | 'render' | 'children' | 'invalid'> {
  /**
   * What the control is called: its accessible name. A press on it focuses the control and
   * does nothing else: a select does not open, a switch does not flip, a checkbox is not ticked.
   */
  label: React.ReactNode
  /** A line of help under the label, read out as the control's description, and kept while there is an error. Phrasing content only. */
  hint?: React.ReactNode | undefined
  /**
   * What is wrong with the value, given by the caller (a server's answer, a check of its own):
   * while there is one, the control is marked invalid, and the message is shown and read out
   * with it. Nothing, `false` or an empty string is no error.
   */
  error?: React.ReactNode | undefined
  /** The one control: an Input, or any Base UI control that takes part in a field. */
  children: React.ReactNode
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

/**
 * What a style's field gives Base UI's field root of what it was given, less what it draws
 * (its label, hint, control and place): checked as its control is left unless
 * `validationMode` says otherwise, and invalid while the caller gives an `error`.
 */
export function fieldRootProps<Given extends Omit<FieldProps, 'label' | 'hint' | 'children' | 'className'>>(
  given: Given,
) {
  const { error, ...root } = given
  return { validationMode: 'onBlur' as const, ...root, invalid: hasContent(error) }
}

/**
 * The name of a style's field, Base UI's label drawn as a `<div>` rather than a native
 * `<label>`: a press on it focuses the control without pressing it, so a select does not open
 * and a switch does not flip.
 */
export function FieldLabel(props: { className: string; children: React.ReactNode }) {
  return (
    <Field.Label nativeLabel={false} render={<div />} className={props.className}>
      {props.children}
    </Field.Label>
  )
}

/**
 * Where a style shows what is wrong with the value, under the control: the caller's `error`
 * while it gives one, and otherwise whatever the field's own checks find.
 */
export function FieldError(props: { error: React.ReactNode; className: string }) {
  const { error, className } = props
  return hasContent(error) ? (
    <Field.Error match className={className}>
      {error}
    </Field.Error>
  ) : (
    <Field.Error className={className} />
  )
}

declare module './components' {
  interface Contract {
    Field: FieldProps
  }
}
