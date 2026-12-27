import { useLabels } from './labels'

// What empties a field or a clearable choice in every style: the keys on its trigger, and the
// button for a pointer.

/**
 * What the trigger of a clearable choice (a Select's, a Combobox's) takes so the keyboard can
 * empty it, by Backspace or Delete, as the contract has it; nothing while there is nothing to
 * clear.
 */
export function clearKeys(canClear: boolean, clear: () => void) {
  if (!canClear) return {}
  return {
    'aria-keyshortcuts': 'Backspace Delete',
    onKeyDown(event: React.KeyboardEvent) {
      if (event.key !== 'Backspace' && event.key !== 'Delete') return
      event.preventDefault()
      clear()
    },
  }
}

/**
 * What a style's clear button takes, the one that empties a field or a choice for a pointer:
 * the keyboard empties it from the field itself, so the button is no stop for Tab, and a press
 * on it leaves the focus where it was. It is named `Labels.clear`.
 */
export function useClearButtonProps() {
  const labels = useLabels()
  return {
    tabIndex: -1,
    'aria-label': labels.clear,
    onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
  }
}
