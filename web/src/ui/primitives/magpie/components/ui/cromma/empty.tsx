import { clsx } from 'clsx'

import { hasContent } from '../contract/content'
import type { EmptyProps } from '../contract/empty'

/**
 * The contract's Empty, drawn by styles/cromma/components/empty.css as CrommaCode says a panel has
 * nothing in it: the caller's icon, large and faint, over the title a step under the ink, the
 * line under it in grey, and the way forward under them all, in the middle of the height it is given,
 * which it grows past rather than let them run out of it.
 */
export function Empty(props: EmptyProps) {
  const { icon, title, description, className, children } = props
  return (
    <div className={clsx('cromma-empty', className)}>
      {hasContent(icon) && (
        <span aria-hidden="true" className="cromma-empty-icon">
          {icon}
        </span>
      )}
      <p className="cromma-empty-title">{title}</p>
      {hasContent(description) && <p className="cromma-empty-description">{description}</p>}
      {hasContent(children) && <div className="cromma-empty-action">{children}</div>}
    </div>
  )
}
