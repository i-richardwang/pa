import { Input as BaseInput } from '@base-ui/react/input'
import { Toggle } from '@base-ui/react/toggle'
import { clsx } from 'clsx'

import type { PasswordInputProps } from '../contract/password-input'
import { usePasswordToggle } from '../contract/password-input'
import { Glyph } from './glyphs'
import { InputStack } from './input'

// A password, typed in the input's shell (styles/cromma/parts/input.css), with
// styles/cromma/components/password-input.css: at its end an eye, struck through while what is
// typed shows. The eye is Base UI's toggle, reached by the keyboard after the input, read out as
// pressed while the password shows, and off while the input is.

const EYE = 'M2 12c2-4.5 5.7-7 10-7s8 2.5 10 7c-2 4.5-5.7 7-10 7s-8-2.5-10-7m13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0'

export function PasswordInput(props: PasswordInputProps) {
  const { className, ...rest } = props
  const { shown, type, toggle } = usePasswordToggle()
  return (
    <div className={clsx('cromma-input cromma-password-input', className)}>
      <BaseInput
        {...rest}
        type={type}
        className="cromma-input-control"
        render={(input, state) => (
          <>
            <InputStack placeholder={rest.placeholder}>
              <input {...input} />
            </InputStack>
            <Toggle {...toggle(state)} className="cromma-password-input-toggle">
              <Glyph d={shown ? `${EYE}M4 4l16 16` : EYE} />
            </Toggle>
          </>
        )}
      />
    </div>
  )
}
