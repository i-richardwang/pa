import { useLayoutEffect, useRef } from 'react'

import { ScrollArea } from './scroll-area'

// The pane, what CrommaCode's window is made of, drawn by styles/cromma/parts/pane.css: a flat rounded
// sheet on the canvas. The sidebar is one (`PANE`), and a Page and each panel of a SplitPage is
// one with a head (`PaneScroll`), its title at the start and its controls at the end, which
// stays at the pane's top while what the pane holds scrolls under it, veiled as it passes.

/** The sheet, a column of what it holds. */
export const PANE = 'cromma-pane'

/**
 * What fills a pane with a head: one scroller, holding the head, then what the pane holds, in
 * `children`. `more` stands on a line of its own at the head's foot: a page's sub-pages.
 */
export function PaneScroll(props: {
  /** What the title is: the page's, or a panel's beside it. */
  heading: 'h1' | 'h2'
  title: string
  /** The title's id, for what it names. */
  titleId?: string | undefined
  /** The state beside the title: a Tag, a Status. */
  status?: React.ReactNode | undefined
  /** The controls at the head's end. */
  actions?: React.ReactNode | undefined
  more?: React.ReactNode | undefined
  children: React.ReactNode
}) {
  const { heading: Heading, title, titleId, status, actions, more, children } = props
  const column = useHeadHeight()
  return (
    <ScrollArea scrollRestoration className="cromma-pane-scroll">
      <div ref={column} className="cromma-pane-column">
        <header className="cromma-pane-head">
          <div className="cromma-pane-heading">
            <Heading id={titleId} data-title={title} className="cromma-pane-title">
              {title}
            </Heading>
            {status && <div className="cromma-pane-status">{status}</div>}
          </div>
          {actions && <div className="cromma-pane-actions">{actions}</div>}
          {more}
        </header>
        {children}
      </div>
    </ScrollArea>
  )
}

/**
 * Tells the scroller how tall the head over it is (`--cromma-pane-head-height`), which goes by its
 * lines, so what the keyboard reaches is scrolled clear of it. Its ref goes on the column whose
 * first child the head is.
 */
function useHeadHeight() {
  const column = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const head = column.current?.firstElementChild
    const pane = column.current?.closest<HTMLElement>('.cromma-pane-scroll')
    if (!(head instanceof HTMLElement) || !pane) return
    const size = new ResizeObserver(() => {
      pane.style.setProperty('--cromma-pane-head-height', `${head.offsetHeight}px`)
    })
    size.observe(head)
    return () => size.disconnect()
  }, [])
  return column
}
