import { Field as BaseField } from '@base-ui/react/field'
import { Fieldset as BaseFieldset } from '@base-ui/react/fieldset'
import { clsx } from 'clsx'

import { FieldLabel, fieldRootProps } from '../contract/field'
import type { FieldGroupProps, SettingRowProps, SettingWidth } from '../contract/setting-row'
import { SettingError } from '../contract/setting-row'

// A setting, drawn by styles/cromma/components/setting-row.css as a row of CrommaCode's settings:
// its name with the hint under it at the start, and at the end the control, in the column its
// selects and segments stand in or, where it is small, at its own size.

/**
 * Whether a row keeps its control at the control's own size at its end, in a SettingRow and a
 * Row alike: an inline control given no width does; any other stands in the one column,
 * whatever its `width`.
 */
export const keepsOwnSize = (inline: boolean, width: SettingWidth | undefined) => inline && width === undefined

/**
 * A press on the label focuses the control without pressing it (FieldLabel). On a phone the name
 * stands over the control's column; a control at its own size stays beside it.
 */
export function SettingRow(props: SettingRowProps) {
  const { label, hint, missing, width, inline = false, children, ...rest } = props
  return (
    <BaseField.Root
      {...fieldRootProps(rest)}
      className={clsx(
        'cromma-ruled-row cromma-setting-row',
        keepsOwnSize(inline, width) ? 'cromma-ruled-row-own cromma-setting-row-inline' : 'cromma-ruled-row-stacks',
      )}
    >
      <div className="cromma-setting-row-words">
        <FieldLabel className="cromma-field-label cromma-setting-row-name">{label}</FieldLabel>
        {hint && (
          <BaseField.Description className="cromma-field-hint cromma-setting-row-hint">{hint}</BaseField.Description>
        )}
      </div>
      <div className="cromma-ruled-row-end cromma-setting-row-control">
        <div className="cromma-setting-row-held">{children}</div>
        <SettingError error={props.error} missing={missing} className="cromma-field-error cromma-setting-row-error" />
      </div>
    </BaseField.Root>
  )
}

/** Settings saved together, each ruled from the one before it; disabled, every control in it is. */
export function FieldGroup(props: FieldGroupProps) {
  return (
    <BaseFieldset.Root disabled={props.disabled} className="cromma-setting-row-group">
      {props.children}
    </BaseFieldset.Root>
  )
}
