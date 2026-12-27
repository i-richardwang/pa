// One choice from a list that opens, in every style: Base UI's Select, which a style dresses.
// To a keyboard and a screen reader the trigger is a combobox showing the chosen option's
// label, named by the label of the field it is in or by `aria-label`; pressed, or given
// Enter, Space or an arrow key, it opens a listbox of options, each saying whether it is
// chosen. The arrow keys move through the options (a disabled one is reached, and said to be
// unavailable, but cannot be chosen), typing an option's first letters moves to it, Enter or
// a press chooses it and closes the list, and Escape closes it with nothing changed. While
// open the list is modal, as Base UI has it: a press outside only closes it, and lands on
// nothing under it. Inside a Base UI field it takes part in it: named by its label, described
// by its hint, marked as wrong once the field finds it so.

/** How large the trigger is: among small controls (`sm`), or a field's (`md`). */
export type SelectSize = 'sm' | 'md'

/** Values retain their type from the option through the change callback. */
export type SelectValue = string | number | null

/** Distinguishes numeric options from text with the same spelling. */
export const selectKey = (value: SelectValue) => `${typeof value}:${value}`

/** One of the choices. */
export interface SelectOption<Value extends SelectValue = string> {
  /**
   * What choosing it reports. `null` is an option that stands for none ("Any team"): its
   * label is shown in the trigger while nothing is chosen, in the placeholder's place.
   */
  value: Value
  /** What it is called: shown in the list, in the trigger once chosen, and what typing matches. */
  label: string
  /** It is listed, and cannot be chosen. */
  disabled?: boolean | undefined
}

export interface SelectProps<Value extends SelectValue = string> {
  options: ReadonlyArray<SelectOption<Value>>
  /** The chosen option's value, held by the app; `null` while nothing is chosen. */
  value?: Value | null | undefined
  /** The option chosen at first, where the select holds its own choice; nothing unless given. */
  defaultValue?: Value | null | undefined
  /** An option was chosen from the list: its value. The chosen one, chosen again, reports nothing. */
  onValueChange?: ((value: Value) => void) | undefined
  /** It cannot be opened, and is passed over by Tab. */
  disabled?: boolean | undefined
  /** What the trigger shows while nothing is chosen: what to choose ("Choose a team"). */
  placeholder?: string | undefined
  /** What the choice is of, for a select with no field's label to name it. */
  'aria-label'?: string | undefined
  /** The name the chosen value is sent under with a form. */
  name?: string | undefined
  /** `md` unless given; `sm` among small controls: a popover's, a toolbar's, a card's head. */
  size?: SelectSize | undefined
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Select: SelectProps
  }
  interface GenericComponents {
    Select: <Value extends SelectValue = string>(props: SelectProps<Value>) => React.ReactNode
  }
}
