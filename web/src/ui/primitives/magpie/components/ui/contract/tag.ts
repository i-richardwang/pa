import type { Tone } from './tone'

/**
 * A short word set beside a title or a name, in every style: what sets it apart (a draft,
 * already set, beta) or a mode the whole page is in (a dry run). It is a `<span>` that only
 * shows: it takes no press, so what acts on it is a control beside it. Its words are what is
 * read, so its tone only colours what they already say; what else a `<span>` takes (a
 * `title`, an `id`, a ref) reaches it, so it can open a Tooltip.
 */
export interface TagProps extends Omit<React.ComponentProps<'span'>, 'className' | 'style' | 'color' | 'children'> {
  /** What it says, in a word or two. */
  children: React.ReactNode
  /** How what it says stands, which colours it: `neutral` unless given. */
  tone?: Tone | undefined
  /** A mark before the words, which the tag sizes. It is drawn only: the words are what is read. */
  icon?: React.ReactNode | undefined
  /** Where it sits in a layout (a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Tag: TagProps
  }
}
