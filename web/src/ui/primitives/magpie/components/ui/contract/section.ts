import { createContext, use } from 'react'

import type { ButtonVariant } from './button'
import { frame } from './frame'
import { useSteadyHeight } from './steady-height'

// The one container content is grouped in, on a page or in a dialog, in every style: a titled
// card (its title a heading, which names it as a region to assistive technology), with a line on
// what it holds and the controls acting on all of it, holding rows, a figure or a table. Its
// title is an `h2` under a page's `h1`, and a level below the Section round it inside one, down
// to `h6`, with nothing passed (`SectionOutline`); a Dialog's, a Sheet's and a Drawer's body
// starts again at `h2`, beside the popup's own title. While what it holds could not be read,
// the card says so in its place (`Labels.readFailed`) with the one way to put it right
// (`Labels.retry`), a button that shows the read under way while it is; why it failed is
// nothing the viewer can act on, so it is not shown. While it is still loading, its caller
// draws it with skeletons in place of what is to come: a Skeleton for its title, a
// TableSkeleton for its table. Once it has loaded, what it holds may be read again or switched
// for another view of it, and the card sees to both itself: what it held last stays, faded,
// while the next is on its way (`refreshing`), and a shorter view leaves the card as tall as it
// was (`view`). So an app puts no box of its own between the card and what it holds, which
// would stand between them at the card's edges and corners.

/** How what could not be read is read again: `onRetry` asks once more, and `retrying` is while it is on its way. */
export interface Retry {
  onRetry: () => void
  retrying: boolean
}

/** What a Section's card holds, which sets how it holds it: rows edge to edge, a figure inset, or a Table clipped to the card. */
export type SectionContent = 'rows' | 'figure' | 'table'

/** How a Section looks: `danger` for what cannot be undone. */
export type SectionVariant = Extract<ButtonVariant, 'danger'>

export interface SectionProps {
  /** What the group is, which names the section; a Skeleton while that is still to be read. */
  title: React.ReactNode
  /** A line under the title on what it holds. */
  description?: React.ReactNode | undefined
  /** Controls acting on the whole section, set against the title: small Buttons, a Segmented. */
  actions?: React.ReactNode | undefined
  /** `danger` for what cannot be undone, which the style marks its own way. */
  variant?: SectionVariant | undefined
  /** `rows` unless given. */
  content?: SectionContent | undefined
  /** What it holds could not be read: the card says so in place of it, with the way to read it again. */
  failure?: Retry | undefined
  /**
   * What it holds is being read again, for another range or a newer answer: it stays, faded, and
   * in use, until the next comes, and the card says it is busy. An answer that comes at once
   * fades nothing.
   */
  refreshing?: boolean | undefined
  /**
   * Which view of what it holds it shows, where a switch changes that (its rows counted by one
   * thing, then by another): across a change of it the card stays as tall as it was, so a shorter
   * view does not pull the page up under the viewer, until the room that leaves is out of view.
   */
  view?: React.Key | undefined
  children?: React.ReactNode | undefined
}

/**
 * What a Section's card says in place of what it does not have, where it would start: one
 * quiet line. A page or a panel with nothing in it at all is an Empty.
 */
export interface SectionEmptyProps {
  children: React.ReactNode
}

/** The level of a Section's title, from `h2` to `h6`. */
export type SectionLevel = 2 | 3 | 4 | 5 | 6

/** Where the outline of Sections starts: a page's, under its `h1`, and a modal popup's body. */
export const OUTLINE_START: SectionLevel = 2

/**
 * The level the title of a Section standing here takes, which each style's Section gives one
 * more to what it holds, and each style's body of a Dialog, a Sheet and a Drawer sets back to
 * `OUTLINE_START`.
 */
export const SectionOutline = createContext<SectionLevel>(OUTLINE_START)

/** A Section's heading where it stands, and the level of the Sections it holds. */
export function useSectionHeading() {
  const level = use(SectionOutline)
  return { Heading: `h${level}` as const, inner: Math.min(level + 1, 6) as SectionLevel }
}

/**
 * What the element a Section's card holds its content in is given: the frame it is to what it
 * holds (docs/contract.md, Frames); its height kept across a change of `view`, `data-room` on it
 * while that leaves room under what it holds, which then takes none of its corners; and that it
 * is busy while what it holds is `refreshing`. With it, how it holds that, where what failed is
 * said as `rows` are.
 */
export function useSectionBody({ content = 'rows', failure, refreshing, view }: SectionProps) {
  const steady = useSteadyHeight<HTMLDivElement>(view)
  const held = failure ? 'rows' : content
  const body = {
    ...frame(held === 'figure' ? 'inset' : 'rows'),
    // A card with one view has no change to be held across.
    ref: view === undefined ? undefined : steady,
    'aria-busy': (refreshing && !failure) || undefined,
  }
  return { content: held, body }
}

declare module './components' {
  interface Contract {
    Section: SectionProps
    SectionEmpty: SectionEmptyProps
  }
}
