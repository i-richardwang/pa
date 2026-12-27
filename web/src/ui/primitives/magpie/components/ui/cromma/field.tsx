import { Field as BaseField } from '@base-ui/react/field'
import { clsx } from 'clsx'

import type { FieldProps } from '../contract/field'
import { FieldError, FieldLabel, fieldRootProps } from '../contract/field'

// A labelled control, drawn by styles/cromma/parts/field.css as CrommaCode's forms stack one: a
// small label, the control under it, then the hint, and what is wrong with it under that.

/**
 * The error the caller gives is shown and read out while it stands; without one, the field
 * shows what its own checks find (the browser's constraints, `validate`) as the control is
 * left, unless told to check at another time, or what the form it is in was told about it by
 * its `name`. A press on the label focuses the control without pressing it (FieldLabel).
 */
export function Field(props: FieldProps) {
  const { label, hint, className, children, ...rest } = props
  return (
    <BaseField.Root {...fieldRootProps(rest)} className={clsx('cromma-field', className)}>
      <FieldLabel className="cromma-field-label">{label}</FieldLabel>
      {children}
      {hint && <BaseField.Description className="cromma-field-hint">{hint}</BaseField.Description>}
      <FieldError error={props.error} className="cromma-field-error" />
    </BaseField.Root>
  )
}
