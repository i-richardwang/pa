import { clsx } from 'clsx'

// The key a choice is shown on and opened from, drawn by styles/cromma/parts/trigger.css: a box
// holding the control, which shows the choice and a chevron at its end, and the clear button
// laid over the control's end. A Select, a Combobox and a DatePicker wear it.

const LOOKS = {
  /** A pill lit from above, 36px, as in CrommaCode's settings. */
  md: 'cromma-trigger-md',
  /** A key of the same face, 24px, its words small, as over CrommaCode's board. */
  sm: 'cromma-trigger-sm',
  /** Words alone, lit as a pill under the pointer and while open, as CrommaCode's composer names its model. */
  quiet: 'cromma-trigger-quiet',
}

export type TriggerLook = keyof typeof LOOKS

/** The classes of the box, in a look; `clearable` where a clear button stands before the chevron. */
export const triggerBox = (look: TriggerLook, clearable = false) =>
  clsx('cromma-trigger', LOOKS[look], clearable && 'cromma-trigger-clearable')
