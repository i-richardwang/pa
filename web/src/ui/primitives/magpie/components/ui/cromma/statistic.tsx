import { clsx } from 'clsx'

import { hasContent } from '../contract/content'
import type { StatisticGridProps, StatisticProps } from '../contract/statistic'
import { StatisticGridRoot } from '../contract/statistic'
import { Skeleton } from './skeleton'

/**
 * A figure a reader comes for, drawn by styles/cromma/components/statistic.css as CrommaCode's usage
 * page sets its own: the name over the figure, what it counts small and grey after it, and under
 * them how far it moved, in its tone's ink, and a word on it. While the figure is read, a Skeleton
 * fills its line.
 */
export function Statistic(props: StatisticProps) {
  const { label, value, unit, change, changeTone = 'neutral', hint, size = 'md' } = props
  const read = value !== null
  const noted = Boolean(change) || hasContent(hint)
  return (
    <div className={clsx('cromma-statistic', `cromma-statistic-${size}`)}>
      {hasContent(label) && <span className="cromma-statistic-label">{label}</span>}
      <span className="cromma-statistic-value">
        {read ? (
          <>
            <span>{value}</span>
            {unit && <span className="cromma-statistic-unit">{unit}</span>}
          </>
        ) : (
          <Skeleton className="cromma-statistic-skeleton" />
        )}
      </span>
      {/* While the figure is read, these hold their room unseen and unread, so their arriving moves nothing. */}
      {noted && (
        <span
          aria-hidden={read ? undefined : true}
          className={clsx('cromma-statistic-notes', !read && 'cromma-statistic-held')}
        >
          {change && <span className={`cromma-statistic-change-${changeTone}`}>{change}</span>}
          {hasContent(hint) && <span>{hint}</span>}
        </span>
      )}
    </div>
  )
}

/**
 * Figures side by side, as many to a line as are 160px wide at least: tiles let into the page, or,
 * inside a frame, columns parted by hairlines, as CrommaCode sets the totals under a chart.
 */
export function StatisticGrid(props: StatisticGridProps) {
  return <StatisticGridRoot {...props} className="cromma-statistic-grid" />
}
