import { useEffectEvent, useLayoutEffect, useState } from 'react'

// The chosen item of a row, followed: for what a style draws under it and slides to the next one
// chosen (a segmented control's thumb, a toggle's mark), and for a row that scrolls to keep it in
// view (scrolling-row.ts).

/**
 * Tells `told` the item in `row` that carries the attribute `mark` (`data-checked`,
 * `data-pressed`, `aria-current`), null where none does or `mark` is null: as the row is first
 * laid out, as the row or the item changes size, before that is painted, and as the mark moves
 * to another item, which a router's links do without the row drawing again.
 */
export function useChosen(
  row: React.RefObject<HTMLElement | null>,
  mark: string | null,
  told: (item: HTMLElement | null, row: HTMLElement | null) => void,
) {
  const tell = useEffectEvent(told)
  useLayoutEffect(() => {
    const within = row.current
    if (!within || mark === null) {
      tell(null, within)
      return
    }
    let item: HTMLElement | null = null
    const resized = new ResizeObserver(() => tell(item, within))
    const find = () => {
      const chosen = within.querySelector<HTMLElement>(`:scope > [${mark}]`)
      if (chosen !== item) {
        if (item) resized.unobserve(item)
        if (chosen) resized.observe(chosen)
        item = chosen
      }
      tell(item, within)
    }
    find()
    resized.observe(within)
    const moved = new MutationObserver(find)
    moved.observe(within, { subtree: true, childList: true, attributeFilter: [mark] })
    return () => {
      resized.disconnect()
      moved.disconnect()
    }
  }, [row, mark])
}

/**
 * The box of the item in `row` that carries `mark`, as `place` reads it from the item and
 * the row, kept current as useChosen tells of it. None while no item carries it, or `mark` is
 * null; so it is none on the server and before the first layout, where a style draws the chosen
 * item as it stands alone.
 */
export function useChosenBox<Box>(
  row: React.RefObject<HTMLElement | null>,
  mark: string | null,
  place: (item: HTMLElement, row: HTMLElement) => Box,
): Box | null {
  const [box, setBox] = useState<Box | null>(null)
  useChosen(row, mark, (item, within) => setBox(item && within ? place(item, within) : null))
  return box
}
