import { clsx } from 'clsx'

import { Scroller } from './scroll-area'

// Where what a popup's card holds scrolls once it outgrows the card (a Menu's rows, a Select's
// options, a Popover's parts), drawn by styles/cromma/parts/popup-area.css. The keys that move
// through what it holds bring each into view, so the area itself is no stop for Tab.

/** The area, filling the card (menu.css). `ref` is on what scrolls. */
export function PopupArea(props: {
  ref?: React.Ref<HTMLDivElement> | undefined
  className?: string | undefined
  children: React.ReactNode
}) {
  return (
    <Scroller viewport={{ ref: props.ref, tabIndex: -1 }} className={clsx('cromma-popup-area', props.className)}>
      {props.children}
    </Scroller>
  )
}
