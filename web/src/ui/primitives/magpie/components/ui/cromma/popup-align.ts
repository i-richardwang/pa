import { useState } from 'react'

/**
 * Which end of its key (`box`) a card wider than it stands in line with, a Select's list or a
 * Popover: the one nearer the window's side, so the card opens towards the room. Read as the card
 * mounts, by what stands in its portal.
 */
export function PopupAlign(props: {
  box: React.RefObject<HTMLElement | null>
  children: (align: 'start' | 'end') => React.ReactNode
}) {
  const [align] = useState<'start' | 'end'>(() => {
    const box = props.box.current
    if (!box) return 'start'
    const { left, right } = box.getBoundingClientRect()
    const past = left + right > window.innerWidth
    return past === (getComputedStyle(box).direction === 'ltr') ? 'end' : 'start'
  })
  return props.children(align)
}
