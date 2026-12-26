import { Input as BaseInput } from '@base-ui/react/input'
import { clsx } from 'clsx'

import type { InputProps } from '../contract/input'

// A line of text to type, drawn by styles/cromma/parts/input.css as the fields of CrommaCode's
// settings: a pill round Base UI's input, which draws its placeholder over it, cut with an
// ellipsis wherever the caret is.

/**
 * A field's input, given as `children`, with its placeholder drawn over it, one on the other,
 * shown while the input shows its own: what is typed hides it however the input is held. The
 * input keeps its own placeholder, unseen, for what it says to assistive technology. Where
 * the input stands in a shell, this is what takes the shell's room, as a field's input does;
 * a field that draws no shell stands it on its own line.
 */
export function InputStack({ placeholder, children }: { placeholder?: string | undefined; children: React.ReactNode }) {
  return (
    <span className="cromma-input-stack">
      {children}
      {placeholder && <span aria-hidden="true" data-placeholder={placeholder} className="cromma-input-placeholder" />}
    </span>
  )
}

export function Input(props: InputProps) {
  const { className, ...rest } = props
  return (
    // The shell is what is seen and placed; the input takes all of its room inside its inset.
    <div className={clsx('cromma-input', className)}>
      <InputStack placeholder={rest.placeholder}>
        <BaseInput {...rest} className="cromma-input-control" />
      </InputStack>
    </div>
  )
}
