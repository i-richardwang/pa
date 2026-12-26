import { useId } from 'react'

import { useLabels } from './labels'

/**
 * How a button says, to a screen reader, that the work its press started is under way: its
 * name gains the words for it (`Labels.inProgress`). This is what Base UI asks of a button
 * that changes while it holds focus: a change to its name is announced, and a change to what
 * is drawn inside it may not be. So while it is busy the button names itself outright, by
 * what named it before, then by an element holding the words, which only a screen reader
 * meets. What named it before is the caller's `aria-labelledby`, or the button itself for
 * its `aria-label`, or else its label, the element a style draws its children in.
 *
 * Gives what the button takes (`button`), what its label takes (`label`), and, while it is
 * busy, what the element with the words takes (`status`), which a style draws out of sight.
 */
export function useBusyName(
  busy: boolean,
  given: { id?: string | undefined; 'aria-label'?: string | undefined; 'aria-labelledby'?: string | undefined },
) {
  const labels = useLabels()
  const ownId = useId()
  const labelId = useId()
  const statusId = useId()
  const id = given.id ?? ownId
  const namedBy = given['aria-labelledby'] ?? (given['aria-label'] === undefined ? labelId : id)
  return {
    button: {
      id,
      'aria-labelledby': busy ? `${namedBy} ${statusId}` : given['aria-labelledby'],
      'aria-busy': busy || undefined,
    },
    label: { id: labelId },
    status: busy ? { id: statusId, children: labels.inProgress } : undefined,
  }
}
