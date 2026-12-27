import { useCallback, useLayoutEffect } from 'react'

import { useChosen } from './chosen-box'
import { focusIntoView } from './focus'

// A row of items that scrolls sideways where they are more than it shows, in every style: a
// segmented control's options, tabs, a page's sub-pages, a group of toggles. Neither the item
// the keyboard reaches nor the one chosen is ever left cut off at its end.

/**
 * What a row that scrolls sideways takes, its item carrying `mark` (`data-checked`,
 * `data-active`, `aria-current`) the chosen one, or `mark` null where none is chosen alone (a
 * group of toggles). The chosen item is brought into view as the row is first drawn, as the
 * choice moves and as the row or the item changes size (the window narrowing, a sidebar opening
 * beside it, its type arriving), by scrolling the row alone (scrollWithin), so the page round it
 * stays where it is; the item the keyboard reaches is brought into view in the row the same way, and the page
 * is scrolled to it as well. The row is marked while it scrolls (useOverflowMark).
 */
export function useScrollingRow(row: React.RefObject<HTMLElement | null>, mark: string | null) {
  // Marked first, as the mark may change how wide the items are.
  useOverflowMark(row)
  useChosen(row, mark, (item, within) => {
    if (item && within) scrollWithin(within, item)
  })
  // The page is scrolled to the item as the keyboard reaches it (focusIntoView); the row, as for the chosen one.
  const onFocus = useCallback(
    (event: React.FocusEvent) => {
      focusIntoView(event)
      const reached = event.target
      if (row.current && reached.parentElement === row.current && reached.matches(':focus-visible'))
        scrollWithin(row.current, reached)
    },
    [row],
  )
  return { onFocus }
}

/** The mark on a row while its items are more than it shows, so it scrolls. */
const OVERFLOWS = 'data-overflows'

/**
 * Marks `row` (`data-overflows`) while its items are more than it shows, laid out as its style
 * lays them where nothing scrolls: each whole, or, in a row they share, each given way down to
 * the least its style lets it take. A style may change the items under the mark, and only
 * there: in a row they share, each then takes its whole words, as it would where the row is not
 * shared.
 *
 * It is measured with the mark taken off, so what the mark changes cannot change whether the
 * row carries it: the answer is the same however often it is asked, so it neither flickers nor
 * stays on past need. It is asked again as the row or an item changes size (the window
 * narrowing, the type arriving, a label changing) and as items come and go; the row's scroll
 * is kept where it was. A pixel's rounding is not more.
 */
function useOverflowMark(row: React.RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const within = row.current
    if (!within) return
    const measure = () => {
      const scrolled = within.scrollLeft
      within.removeAttribute(OVERFLOWS)
      within.toggleAttribute(OVERFLOWS, within.scrollWidth - within.clientWidth > 1)
      within.scrollLeft = scrolled
    }
    const resized = new ResizeObserver(measure)
    const watch = () => {
      resized.disconnect()
      resized.observe(within)
      for (const item of within.children) resized.observe(item)
    }
    watch()
    measure()
    const changed = new MutationObserver(watch)
    changed.observe(within, { childList: true })
    return () => {
      resized.disconnect()
      changed.disconnect()
    }
  }, [row])
}

/**
 * Scrolls `row` to bring `item` into view. Where the item fits the room its scroll padding
 * leaves between what its style draws at its ends (a fade, a ring's reach), the least that
 * brings it whole into that room. Where it is wider (no item is wider than the row's own box,
 * but one may be wider than that room), to the middle of the row: what is drawn at either end
 * then falls on the item's own insets before its words, as little on one side as on the other,
 * and near an end of the row, where the scroll stops short of the middle, on one side alone, or
 * on neither, as there is less past that end.
 */
function scrollWithin(row: HTMLElement, item: Element) {
  const { scrollPaddingLeft, scrollPaddingRight } = getComputedStyle(row)
  const edge = row.getBoundingClientRect().left + row.clientLeft
  const start = edge + (Number.parseFloat(scrollPaddingLeft) || 0)
  const end = edge + row.clientWidth - (Number.parseFloat(scrollPaddingRight) || 0)
  const box = item.getBoundingClientRect()
  if (box.width > end - start) row.scrollLeft += (box.left + box.right) / 2 - (edge + row.clientWidth / 2)
  else if (box.left < start) row.scrollLeft += box.left - start
  else if (box.right > end) row.scrollLeft += box.right - end
}
