import { useLabels } from './labels'
import { composing } from './typing'

// A page's search of what it lists (SearchInput), and what every style's searches are made of:
// the key that empties a search, and what a search's status line says.

/**
 * A page's search of what it lists, in every style: a field (`type="search"`, a searchbox to a
 * screen reader, named by `aria-label`) whose text is held by its caller, which narrows the
 * list as it is typed. Once something is typed, Escape empties it, and so does a button for a
 * pointer (`Labels.clear`), a press on which leaves the focus in the field; in a dialog or a
 * popover, that Escape is the field's, and the next one closes it. While the list follows what
 * was typed (`searching`), the field shows work under way, which a style may show in the
 * button's place; Escape empties it all the same. How long typing rests before the caller
 * searches is the caller's.
 */
export interface SearchInputProps {
  /** What it searches, as a screen reader names the field: "Search people". */
  'aria-label': string
  /** What it searches, in a few words, shown while it is empty. */
  placeholder?: string | undefined
  /** What is typed. */
  value: string
  /**
   * Each change to what is typed, `''` as it is emptied; a word composed through an input
   * method once it is committed (`useCommittedText`).
   */
  onValueChange: (value: string) => void
  /** The list is following what was typed. */
  searching?: boolean | undefined
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

/**
 * What a style's SearchInput gives its field as `onKeyDown`: once something is typed, Escape
 * empties it (`clear`), the browser's own use of the key held back, so a popup the field is in
 * stays open (`innermostEscape`). An Escape that ends a word composed by an input method is the
 * input method's.
 */
export const clearOnEscape = (value: string, clear: () => void) => (event: React.KeyboardEvent) => {
  if (event.key !== 'Escape' || value === '' || composing(event)) return
  event.preventDefault()
  clear()
}

/**
 * What a search's status line says to assistive technology, inside the status part Base UI
 * gives a Combobox or an Autocomplete: that it is searching, or how many it found, and how
 * many of them are listed where that is fewer; nothing before anything is found, as a list
 * that found nothing says so itself.
 */
export function SearchStatus(props: { searching?: boolean | undefined; found: number; listed?: number | undefined }) {
  const labels = useLabels()
  const { searching = false, found, listed = found } = props
  if (searching) return labels.searching
  return found === 0 ? null : labels.found(found, listed)
}

declare module './components' {
  interface Contract {
    SearchInput: SearchInputProps
  }
}
