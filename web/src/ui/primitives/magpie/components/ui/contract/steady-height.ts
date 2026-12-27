import { useCallback, useLayoutEffect, useRef } from 'react'

// A switch that swaps what a component shows, such as a Section's table for another view of its
// rows, or a table's page for a shorter one, can leave the page shorter than it was. Scrolled
// down to it, the viewer would then be pulled up the page: the scroller cannot stay where it was
// past its new end. So what shows it is held at least as tall as it was when the switch was
// made, and the space it keeps is let go once it is out of view below the scroller's edge, where
// giving it back moves nothing in sight. While there is such space, the element says so
// (`data-room`): what it holds ends short of its foot, and takes no shape from it there. A
// component puts it on an element it draws; a page asks for it by a prop (a Section's `view`), so
// no box of the page's comes between a component and what it holds.

/** Where the nearest ancestor that scrolls down ends in the viewport, or the viewport's own end when it is the page that scrolls. */
function scrollerEdge(element: HTMLElement): number {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent)
    if (overflowY === 'auto' || overflowY === 'scroll') return parent.getBoundingClientRect().bottom
  }
  return window.innerHeight
}

/** Where what an element holds ends, in the viewport, whatever height it is held at. */
function contentBottom(element: HTMLElement): number {
  const last = element.lastElementChild
  return last ? last.getBoundingClientRect().bottom : element.getBoundingClientRect().top
}

/**
 * Holds the element the returned ref is put on at least as tall as it was each time `view`
 * changes, until the space that keeps is out of view. `view` is what the element shows: the
 * switch's value, or a table's page. The ref watches whichever element it is put on, from when
 * it is there, so a part drawn only once it has something to show (a table's rows) is held all
 * the same. `data-room` is on it while it is taller than what it holds.
 */
export function useSteadyHeight<T extends HTMLElement>(view: unknown) {
  const element = useRef<T | null>(null)
  /** How tall the element was last laid out: `null` until it is, once it is put there. */
  const height = useRef<number | null>(null)

  // Before a change is painted, `height` is still what the element was. An element put there
  // since it was last laid out was nothing as tall before, so there is no height to hold.
  // biome-ignore lint/correctness/useExhaustiveDependencies: it acts on each change of `view`, which it holds the height across
  useLayoutEffect(() => {
    const held = element.current
    if (!held || height.current === null) return
    held.style.minHeight = `${height.current}px`
    settle(held)
  }, [view])

  // `height` is kept current as the element grows or shrinks, as when a new range's report comes,
  // and so is the room it keeps, as what it holds does within it or is put in another's place.
  return useCallback((held: T | null) => {
    element.current = held
    if (!held) return
    height.current = null
    const sizes = new ResizeObserver(() => {
      settle(held)
      height.current = held.offsetHeight
    })
    const watch = () => {
      for (const each of [held, ...held.children]) sizes.observe(each)
    }
    const parts = new MutationObserver(watch)
    parts.observe(held, { childList: true })
    watch()
    const onScroll = () => settle(held)
    document.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      element.current = null
      sizes.disconnect()
      parts.disconnect()
      document.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [])
}

/** Lets go of the space an element is held at once it is all below the scroller's edge, and says whether it keeps any. */
function settle(element: HTMLElement) {
  if (!element.style.minHeight) return
  const bottom = contentBottom(element)
  if (bottom >= scrollerEdge(element)) element.style.minHeight = ''
  const foot =
    element.getBoundingClientRect().bottom - (Number.parseFloat(getComputedStyle(element).paddingBottom) || 0)
  // Less than a pixel is a rounding of layout, not room.
  element.toggleAttribute('data-room', element.style.minHeight !== '' && foot - bottom >= 1)
}
