import { Children, isValidElement } from 'react'

import type { Tone } from './tone'

// A figure a reader comes for, in every style: the number itself, what it counts after it,
// its name, and where given, how far it moved and a word on it. The caller writes the number
// as it is to be read ("1,284", "$42.50", "94.1%"), so it is said as written; while it is
// read, its place is held by a placeholder of its size, hidden from assistive technology, its
// name stays, and what goes with the figure (its unit, change and word) waits for it, the
// change and the word holding their room unseen, so the figure arriving moves nothing round it.
// What a figure does as it changes (a style may roll its characters to the new ones) is the
// style's, and every style says the new figure at once.
//
// Figures side by side stand in a StatisticGrid: a list of them, each figure an item, on
// columns all as wide, `repeat(auto-fit, minmax(min(<least>, 100%), 1fr))`, as many to a line
// as are at least the style's least width, so a column is as wide whatever its figure says,
// and a figure arriving, or changing to more digits or fewer, moves none beside it.

/** How large a figure is set: one of a row of figures (`md`), or the one a page leads with (`lg`). */
export type StatisticSize = 'md' | 'lg'

/** What a change means to the reader: for the better, for the worse, or neither. */
export type ChangeTone = Extract<Tone, 'neutral' | 'success' | 'danger'>

export interface StatisticProps {
  /** What the figure is ("Total tokens"); a page's leading figure may go without, where the heading over it says. */
  label?: React.ReactNode | undefined
  /** The figure, written as it is read; null while it is read. */
  value: string | null
  /** What it counts, small after it ("tokens", "d", "/ 7"). */
  unit?: string | undefined
  /** How far it moved since the last period, written with its sign ("+12%", "-1.8%"). */
  change?: string | undefined
  /** What the change means: `neutral` unless given. Drawn in its tone's colour, and said by its sign. */
  changeTone?: ChangeTone | undefined
  /** A word on the figure, after the change: what it is compared with, what it holds. */
  hint?: React.ReactNode | undefined
  /** `md` unless given. */
  size?: StatisticSize | undefined
}

export interface StatisticGridProps {
  /** What the figures are, where no heading over them says it. */
  'aria-label'?: string | undefined
  /** The Statistics, each on a column of its own. */
  children: React.ReactNode
}

/**
 * A style's StatisticGrid is made of this: the figures in a list with the style's `className`,
 * which lays its columns, each figure an item of its own and nothing an empty one.
 */
export function StatisticGridRoot(props: StatisticGridProps & { className: string }) {
  return (
    <ul aria-label={props['aria-label']} className={props.className}>
      {Children.toArray(props.children).map((figure, index) => (
        <li key={isValidElement(figure) ? figure.key : index}>{figure}</li>
      ))}
    </ul>
  )
}

declare module './components' {
  interface Contract {
    Statistic: StatisticProps
    StatisticGrid: StatisticGridProps
  }
}
