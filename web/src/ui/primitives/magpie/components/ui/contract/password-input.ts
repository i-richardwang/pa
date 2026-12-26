import type { Input } from '@base-ui/react/input'
import { useState } from 'react'

import type { InputProps } from './input'
import { useLabels } from './labels'

/**
 * A password, in every style: an Input whose text is hidden, with a button at its end that
 * shows it while it is on (named by the labels' `showPassword`, its state read out as pressed
 * or not). The button is disabled with the input, however the input is disabled (its own
 * `disabled`, or the Field or Fieldset it is in), and a press on it leaves the focus in the
 * input; the keyboard reaches it after the input. Only the input's `type` changes, so a
 * password manager finds it as it would any password field: say which password it is with
 * `autoComplete` (`current-password`, `new-password`), which reaches the input as it is given.
 * Its ref is the input.
 */
export type PasswordInputProps = Omit<InputProps, 'type'>

/**
 * What a style's PasswordInput does, whatever it looks like: the input's `type`, and the props
 * of Base UI's Toggle that shows the password, given the state Base UI's Input renders with,
 * where the disabled state of the Field around it is folded into the input's own. A style
 * draws the toggle from the Input's `render`, so that state reaches it.
 */
export function usePasswordToggle() {
  const labels = useLabels()
  const [shown, setShown] = useState(false)
  return {
    shown,
    type: shown ? 'text' : 'password',
    toggle: (input: Input.State) => ({
      pressed: shown,
      onPressedChange: setShown,
      disabled: input.disabled,
      'aria-label': labels.showPassword,
      // The focus stays where the typing is; the keyboard still reaches the button by Tab.
      onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
    }),
  }
}

declare module './components' {
  interface Contract {
    PasswordInput: PasswordInputProps
  }
}
