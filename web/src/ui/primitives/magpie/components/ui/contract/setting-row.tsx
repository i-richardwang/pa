import { Field } from '@base-ui/react/field'

import { hasContent } from './content'
import type { FieldProps } from './field'
import { FieldError } from './field'

// A setting in a Section's card, in every style: what it is (its name, and a line of help
// under it) at the start of the row and the control that sets it at the end, side by side
// wherever the card has room for both. It is Base UI's field, as a Field is, so its name is
// the control's and it is checked as a Field checks its control. The settings saved together
// are a FieldGroup, a line between each two, which `disabled` turns off as a whole. How far in
// the rows stand, how they are ruled and where a narrow card stacks them are the style's.

/**
 * What kind of control a row holds, which sets how wide it stands beside the name: a field
 * typed into (`input`), a choice from a list (`select`), or a few segments (`segmented`).
 */
export type SettingWidth = 'input' | 'select' | 'segmented'

/**
 * One setting: its name and a line of help, and the one control that sets it, or what it is
 * where it is only shown (a date, a state). It takes what a Field takes, less its place.
 */
export interface SettingRowProps extends Omit<FieldProps, 'className'> {
  /**
   * What is said under a required control left empty, in place of the browser's own words,
   * once it has been checked. What else finds the value wrong says its own message there.
   */
  missing?: React.ReactNode | undefined
  /**
   * The kind of control beside the name, which sets its width: `input` unless given, but for
   * an inline control, which keeps its own size unless given one.
   */
  width?: SettingWidth | undefined
  /**
   * A small control (a switch, a few segments, a button) at the row's end, at its own size
   * unless given a `width`, rather than in the column a field stands in. Whether it stays
   * beside its name on the narrowest card is the style's.
   */
  inline?: boolean | undefined
}

/** SettingRows saved together, a line between each two. `disabled` turns off every control in it, Base UI's included. */
export interface FieldGroupProps {
  disabled?: boolean | undefined
  children: React.ReactNode
}

/**
 * Where a style shows what is wrong with a setting's value, under its control: the caller's
 * `error` while it gives one; else, once a required control left empty has been checked,
 * `missing` where it is given; else whatever the field's own checks find, in their words.
 */
export function SettingError(props: { error: React.ReactNode; missing: React.ReactNode; className: string }) {
  const { error, missing, className } = props
  if (hasContent(error) || !hasContent(missing)) return <FieldError error={error} className={className} />
  return (
    <Field.Validity>
      {({ validity }) =>
        validity.valueMissing ? (
          <Field.Error match="valueMissing" className={className}>
            {missing}
          </Field.Error>
        ) : (
          <Field.Error className={className} />
        )
      }
    </Field.Validity>
  )
}

declare module './components' {
  interface Contract {
    FieldGroup: FieldGroupProps
    SettingRow: SettingRowProps
  }
}
