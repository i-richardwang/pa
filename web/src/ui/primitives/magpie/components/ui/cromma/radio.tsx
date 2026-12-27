import { Radio as BaseRadio } from '@base-ui/react/radio'
import { RadioGroup as BaseRadioGroup } from '@base-ui/react/radio-group'

import { useLabelledByChildren } from '../contract/content'
import type { RadioGroupProps, RadioProps } from '../contract/radio'

// One choice of several, drawn by styles/cromma/parts/choice.css and radio.css: a thin ring, the
// chosen one's blue round a dot, as CrommaCode's menus mark one. With words beside it, a label
// holds the two, so a press on either chooses it, and the words name it outright, even inside a
// field whose own label names the group.

/** Holds which radio inside is chosen; how they are laid out is the caller's. */
export function RadioGroup<Value>(props: RadioGroupProps<Value>) {
  return <BaseRadioGroup<Value> {...props} />
}

export function Radio<Value>(props: RadioProps<Value>) {
  const { children, ...rest } = props
  const { labelled, control, words } = useLabelledByChildren(children)
  const circle = (
    <BaseRadio.Root<Value> {...control} {...rest} className="cromma-choice-control cromma-radio">
      <BaseRadio.Indicator className="cromma-radio-dot" />
    </BaseRadio.Root>
  )
  if (!labelled) return circle
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the circle inside is the control, named by the words through aria-labelledby
    <label className="cromma-choice-label">
      {circle}
      <span {...words} className="cromma-choice-text">
        {children}
      </span>
    </label>
  )
}
