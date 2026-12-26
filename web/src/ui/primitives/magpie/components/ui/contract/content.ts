import { Children, useId } from 'react'

/**
 * Whether what a caller passed draws anything: nothing, `false` and an empty string draw
 * nothing, so a button given them has no words, a box no label, a field no error.
 */
export const hasContent = (node: React.ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== ''

/** Whether a list, a table or a box of rows was given none to draw, and so says it holds none. */
export const hasNoChildren = (children: React.ReactNode) => Children.toArray(children).length === 0

/**
 * How a box or a circle is named by the words drawn beside it (a Checkbox's or a Radio's
 * `children`): outright, by the element holding them, so the label of a field or a group
 * around it, which names the whole, does not name it too. Gives whether there are words, what
 * the control takes (a caller's own `aria-labelledby`, spread after, stands over it), and what
 * the element holding the words takes.
 */
export function useLabelledByChildren(children: React.ReactNode) {
  const id = useId()
  const labelled = hasContent(children)
  return { labelled, control: { 'aria-labelledby': labelled ? id : undefined }, words: { id } }
}
