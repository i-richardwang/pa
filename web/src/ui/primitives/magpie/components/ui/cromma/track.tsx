import { clsx } from 'clsx'

import { useChosenBox } from '../contract/chosen-box'
import { Truncate } from './truncate'

// The groove, drawn by styles/cromma/parts/track.css: items in a row on a flat grey ground, the
// chosen one on a lighter plate, the thumb, that slides to the next one chosen. A Segmented,
// Tabs and a Page's sub-pages wear it: the ground (trackClass, saying its size) holds the row
// (trackRowClass, saying how its items take it), which holds the thumb and the items
// (`TRACK_ITEM`), and scrolls sideways inside the ground where they are more than it shows
// (useScrollingRow).

const SIZES = {
  /** 24px, its words small, as over CrommaCode's suggestion board. */
  sm: 'cromma-track-sm',
  /** 28px, its words small, as in CrommaCode's settings. */
  md: 'cromma-track-md',
  /** 28px, its words the body's, as CrommaCode heads a pane with its views. */
  views: 'cromma-track-views',
}

const ROWS = {
  /** The items give way to share the row, their words cut (TrackLabel) down to about five characters, past which it scrolls. */
  shares: 'cromma-track-shares',
  /** As `shares`, in equal parts: each item as wide as the others until the row scrolls. */
  equal: 'cromma-track-equal',
  /** The items keep their own widths, and the row scrolls past what holds it. */
  scrolls: 'cromma-track-scrolls',
}

/** A track's ground, in its size. */
export const trackClass = (size: keyof typeof SIZES) => clsx('cromma-track', SIZES[size])

/** The row on a track's ground, holding its thumb and its items: how they take it. */
export const trackRowClass = (row: keyof typeof ROWS) => clsx('cromma-track-row', ROWS[row])

/** An item of a track: a radio, a tab or a link, holding its words in TrackWords or TrackLabel. */
export const TRACK_ITEM = 'cromma-track-item'

/** What stands before an item's words, on their line's middle. */
export const TRACK_ICON = 'cromma-track-icon'

/** The thumb, laid under the items at the chosen one's box: where useThumb writes it, or another's variables mapped onto it. */
export const TRACK_THUMB = 'cromma-track-thumb'

/** The thumb useThumb places. */
export const TrackThumb = () => <span aria-hidden="true" className={TRACK_THUMB} />

/**
 * An item's words, which are cut where the item is narrower than they are, as it is past the
 * most a row lets an item take, and shown whole by a TruncateTrigger round the item. An icon
 * among them stands on their line's middle, before them.
 */
export function TrackWords({ children }: { children: React.ReactNode }) {
  return (
    <span className="cromma-track-words">
      <Truncate>{children}</Truncate>
    </span>
  )
}

/**
 * An option's words in a row that shares its width (TrackWords), never cut below about five
 * characters, or all of them where they are fewer.
 */
export function TrackLabel({ children }: { children: string }) {
  return (
    <span data-words={children} className="cromma-track-label">
      <TrackWords>{children}</TrackWords>
    </span>
  )
}

/**
 * What a track takes to stand its thumb under its item carrying `mark` (`data-checked`,
 * `aria-current`): where that item is, as the variables the sheet places the thumb by, and
 * `data-measured` once it is known. Put on the row.
 */
export function useThumb(row: React.RefObject<HTMLElement | null>, mark: string) {
  const thumb = useChosenBox(row, mark, thumbAt)
  return thumb ? { style: thumb, 'data-measured': '' } : {}
}

const thumbAt = (chosen: HTMLElement) =>
  ({
    '--cromma-track-thumb-left': `${chosen.offsetLeft}px`,
    '--cromma-track-thumb-top': `${chosen.offsetTop}px`,
    '--cromma-track-thumb-width': `${chosen.offsetWidth}px`,
    '--cromma-track-thumb-height': `${chosen.offsetHeight}px`,
  }) as React.CSSProperties
