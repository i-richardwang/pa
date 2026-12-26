import { Field as BaseField } from '@base-ui/react/field'
import { clsx } from 'clsx'

import type { TextareaProps } from '../contract/textarea'
import { splitTextareaProps } from '../contract/textarea'

// Text of several lines: the textarea is itself the input's shell (styles/cromma/parts/input.css),
// drawn for several lines by styles/cromma/components/textarea.css.

export function Textarea(props: TextareaProps) {
  const { control, textarea, className } = splitTextareaProps(props)
  return (
    // Base UI's field control, rendered as a textarea, so the field around it names, describes and judges it.
    <BaseField.Control
      {...control}
      className={clsx('cromma-input cromma-textarea', className)}
      render={<textarea {...textarea} />}
    />
  )
}
