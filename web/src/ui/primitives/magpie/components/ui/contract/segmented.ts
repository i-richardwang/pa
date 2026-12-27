// A choice of a few, side by side, one of them always chosen: a view to show, a period to
// count over. Every style draws it on Base UI's RadioGroup, each option a Radio, so to a
// keyboard and a screen reader it is a radio group named by `aria-label`, each option a radio
// that says whether it is checked. It is one stop for Tab, which lands on the chosen option;
// the arrow keys move to the next option and choose it, passing over a disabled one; and the
// chosen option cannot be un-chosen, only another chosen in its place.

/** One of the choices. */
export interface SegmentedOption<Value extends string = string> {
  /** What choosing it reports. */
  value: Value
  /** What it is called: shown on it, and its name to a screen reader. */
  label: string
  /** Drawn before the label, which the option sizes. */
  icon?: React.ReactNode | undefined
  /** It is shown, and cannot be chosen. */
  disabled?: boolean | undefined
}

export interface SegmentedProps<Value extends string = string> {
  /** What the choice is of, said by a screen reader as the group's name. */
  'aria-label': string
  /** The chosen option's value: always one of the options'. */
  value: Value
  /** Another option was chosen, by a press or an arrow key: its value. The chosen one, pressed again, reports nothing. */
  onValueChange: (value: Value) => void
  options: ReadonlyArray<SegmentedOption<Value>>
  /** As wide as what holds it, the options sharing it equally; as wide as its labels unless given. */
  block?: boolean | undefined
  /** Where it sits in a layout (a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Segmented: SegmentedProps
  }
  interface GenericComponents {
    Segmented: <Value extends string>(props: SegmentedProps<Value>) => React.ReactNode
  }
}
