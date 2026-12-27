import { useId } from 'react'

import { focusIntoView } from './focus'
import type { Orientation } from './placement'

/**
 * Where content scrolls inside the page, down or across, under a scrollbar the style draws over the
 * content rather than beside it: a dialog's body, a list in a card, a panel under a header, a table
 * wider than its card. Base UI's ScrollArea, whose viewport can be reached with the keyboard while
 * there is more to scroll to, so a reader with no pointer can scroll it with the arrow keys, and is
 * out of the order of focus while there is not.
 */
export interface ScrollAreaProps {
  children: React.ReactNode
  /**
   * Which way it scrolls: down (`vertical`, unless given), as a page or a list does, or across
   * (`horizontal`), as a wide table or a long row of tags does.
   */
  orientation?: Orientation | undefined
  /**
   * Scrolling down, content cut off at the top or the foot fades out into it, as far as there
   * is more past that edge, so what is beyond is seen to be there: a list in a card of fixed
   * height. Across, it reads nothing of this: it cannot know where its content's words fall (a
   * table's columns, a code block's line ends), so a fade could land on blank space; instead a
   * shade always falls on each side with more past it, deepening as the content is scrolled from
   * that side, and the focus is brought into view clear of it.
   */
  fade?: boolean | undefined
  /**
   * Named for an app's router, which may keep the place of whatever scrolls (useScrollName),
   * so on each page it opens where its content starts, not where the last page's was left. What
   * a Page or a SplitPage's panel holds and the command palette's results are named so in every
   * style.
   */
  scrollRestoration?: boolean | undefined
  /**
   * Where it sits and how much room it takes (a height, a maximum height, `flex-1`), within
   * which its content scrolls; never how it looks.
   */
  className?: string | undefined
}

/**
 * What names a scroller for an app's router, spread on the element that scrolls. A router that
 * keeps the place of whatever scrolls knows a scroller it has no name for by where it lies in
 * the document, so one lying there on the next page is taken for the same one and opens where
 * the last was left. Named, a scroller has a name no other scroller and no later page has, so
 * it opens where its content starts. A router that keeps no places reads nothing of it.
 */
export function useScrollName() {
  return { 'data-scroll-restoration-id': useId() }
}

/**
 * What a style's ScrollArea gives its viewport: the name its scroll is kept by, where
 * `scrollRestoration` asks; and, where its edges are shaded or faded, what takes the keyboard's
 * focus in it scrolled clear of them.
 */
export function useScrollViewport({ orientation, fade, scrollRestoration }: ScrollAreaProps) {
  const name = useScrollName()
  return {
    ...(scrollRestoration && name),
    onFocus: orientation === 'horizontal' || fade ? focusIntoView : undefined,
  }
}

declare module './components' {
  interface Contract {
    ScrollArea: ScrollAreaProps
  }
}
