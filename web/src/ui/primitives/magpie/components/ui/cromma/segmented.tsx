import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { clsx } from 'clsx'
import { useRef } from 'react'

import { useScrollingRow } from '../contract/scrolling-row'
import type { SegmentedProps as ContractProps } from '../contract/segmented'
import { TRACK_ICON, TRACK_ITEM, TrackLabel, TrackThumb, trackClass, trackRowClass, useThumb } from './track'
import { TruncateTrigger } from './truncate'

// A choice of a few, as CrommaCode's settings offer one: drawn on the groove
// (styles/cromma/parts/track.css), with what is its own in styles/cromma/components/segmented.css,
// the chosen option on the thumb that slides to the next choice. Until the thumb has been
// measured (on the server, and before the first layout) the chosen option draws the plate
// itself, so nothing is ever drawn unchosen. A track is never wider than what holds it: its
// options share it, an option's label longer than its share cut and shown whole on demand
// (Truncate), but never below about five characters; past that the options scroll sideways,
// each with its whole label (cut only where it is wider than the row), the chosen one and the
// one the keyboard reaches brought into view.

/** The contract's Segmented, in CrommaCode's two sizes. */
export type SegmentedProps<Value extends string = string> = ContractProps<Value> & {
  /** `md`, 28px, unless given, as in CrommaCode's settings; `sm`, 24px, as beside its board's small keys. */
  size?: 'sm' | 'md' | undefined
}

export function Segmented<Value extends string>(props: SegmentedProps<Value>) {
  const { 'aria-label': label, value, onValueChange, options, block = false, size = 'md', className } = props
  const row = useRef<HTMLDivElement>(null)
  const thumb = useThumb(row, 'data-checked')
  const scrolling = useScrollingRow(row, 'data-checked')

  return (
    <div className={clsx(trackClass(size), block && 'cromma-segmented-block', className)}>
      <RadioGroup<Value>
        ref={row}
        {...thumb}
        {...scrolling}
        aria-label={label}
        value={value}
        onValueChange={onValueChange}
        className={trackRowClass(block ? 'equal' : 'shares')}
      >
        <TrackThumb />
        {options.map((option) => (
          <TruncateTrigger key={option.value}>
            <Radio.Root<Value> value={option.value} disabled={option.disabled} className={TRACK_ITEM}>
              {option.icon && <span className={TRACK_ICON}>{option.icon}</span>}
              <TrackLabel>{option.label}</TrackLabel>
            </Radio.Root>
          </TruncateTrigger>
        ))}
      </RadioGroup>
    </div>
  )
}
