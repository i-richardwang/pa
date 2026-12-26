import type { useRender } from '@base-ui/react/use-render'

// Things a reader looks over side by side, in every style: a grid of cards, one to each thing
// (a subscription, a model, a project), each titled with its name (an `h3`), a quiet line under
// it, and what it holds, a few figures or the counts it is summed up by. A card that opens the
// page it stands for holds the one way there, a CardLink as its title, whose hit area is
// stretched over the whole card; one that opens nothing stays still under the pointer. A card
// whose figures cannot be shown says why in their place, with the way to where that is put
// right. While cards are read, CardSkeletons hold their places. How many stand to a line, how
// far apart, and how a card is drawn and lit are the style's.

/**
 * Why what a card or an entry would show cannot be shown (it was never read, or not for days),
 * and the way to where that is put right: a small ButtonLink, a small Button.
 */
export interface Unavailable {
  /** What is wrong, in a few words. */
  reason: React.ReactNode
  /** The way to where it is put right. */
  action?: React.ReactNode | undefined
}

/** The cards side by side, as many to a line as fit: a list to assistive technology. */
export interface CardGridProps {
  /** What the cards are, where nothing beside the grid says so. */
  'aria-label'?: string | undefined
  /** Cards and CardSkeletons. */
  children: React.ReactNode
}

export interface CardProps {
  /** What the card stands for, its heading; a CardLink where it opens that thing's page. */
  title: React.ReactNode
  /** A quiet line under the title: on what plan, whose, of what kind. */
  description?: React.ReactNode | undefined
  /** What it would show cannot be: why, in place of what it holds, with the way to put it right. */
  unavailable?: Unavailable | undefined
  /** What it holds under its title: figures, the counts it is summed up by. */
  children?: React.ReactNode | undefined
}

/**
 * The way to the page a card stands for, given as its `title`: an `<a>` (`href`), or the
 * router's link in its place (`render`), its hit area stretched over the whole card, which is
 * lit while the link has the keyboard. `children` is the card's name.
 */
export interface CardLinkProps extends Omit<useRender.ComponentProps<'a'>, 'className' | 'style' | 'children'> {
  children: React.ReactNode
}

/**
 * A Card while it is read, hidden from assistive technology: its title and line held by the
 * style's bars, and what it holds by the skeletons in `children`.
 */
export interface CardSkeletonProps {
  children?: React.ReactNode | undefined
}

declare module './components' {
  interface Contract {
    Card: CardProps
    CardGrid: CardGridProps
    CardLink: CardLinkProps
    CardSkeleton: CardSkeletonProps
  }
}
