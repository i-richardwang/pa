import { clsx } from 'clsx'

import type { TagProps } from '../contract/tag'
import { Truncate } from './truncate'

// A short word beside a name, drawn by styles/cromma/components/tag.css as CrommaCode's are: a plain
// one on the quiet fill with small corners ("Not installed"), one with a tone in a round wash of it
// ("Active"). Words longer than its room are cut short, and shown whole on demand (Truncate).

/** The contract's Tag: a `<span>` that passes on what a `<span>` takes. */
export function Tag(props: TagProps) {
  const { tone = 'neutral', icon, className, children, ...rest } = props
  return (
    <span {...rest} className={clsx('cromma-tag', `cromma-tag-${tone}`, className)}>
      {icon && (
        <span aria-hidden="true" className="cromma-tag-icon">
          {icon}
        </span>
      )}
      <span className="cromma-tag-words">
        <Truncate>{children}</Truncate>
      </span>
    </span>
  )
}
