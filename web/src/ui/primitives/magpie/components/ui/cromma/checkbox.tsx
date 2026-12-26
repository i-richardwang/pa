import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox'
import { CheckboxGroup as BaseCheckboxGroup } from '@base-ui/react/checkbox-group'

import type { CheckboxGroupProps, CheckboxProps } from '../contract/checkbox'
import { useLabelledByChildren } from '../contract/content'
import { Glyph, TickGlyph } from './glyphs'

// A box to tick, drawn by styles/cromma/parts/choice.css and checkbox.css: a small square key that
// turns to the brand's as it is ticked, or, mixed, holds a dash. With words beside it, a label
// holds the two, so a press on either ticks the box, and the words name it outright, even inside
// a field or a group whose own label names the whole.

export function Checkbox(props: CheckboxProps) {
  const { children, ...rest } = props
  const { labelled, control, words } = useLabelledByChildren(children)
  const box = (
    <BaseCheckbox.Root {...control} {...rest} className="cromma-choice-control cromma-checkbox">
      <BaseCheckbox.Indicator
        className="cromma-checkbox-indicator"
        render={(indicator, { indeterminate }) => (
          <span {...indicator}>{indeterminate ? <Glyph d="M7 12h10" /> : <TickGlyph />}</span>
        )}
      />
    </BaseCheckbox.Root>
  )
  if (!labelled) return box
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the box inside is the control, named by the words through aria-labelledby
    <label className="cromma-choice-label">
      {box}
      <span {...words} className="cromma-choice-text">
        {children}
      </span>
    </label>
  )
}

/** Holds which boxes inside are ticked; how they are laid out is the caller's. */
export function CheckboxGroup(props: CheckboxGroupProps) {
  return <BaseCheckboxGroup {...props} />
}
