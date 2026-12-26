/**
 * What stands in the place of content there is none of, in every style: in a table, a list, a
 * panel. It says what is missing in its title, why or what would fill it under that, and
 * offers the way forward (a Button to create the first one) as its children. The picture
 * above is drawn only; the words are what is read. It is the caller's icon, or, in a style
 * whose original draws one picture over every empty place, that picture in its stead. It is
 * part of the page, not a live region: where content goes away while the reader is there (the
 * last item removed, a search that finds nothing), saying so is the caller's.
 */
export interface EmptyProps {
  /** What is missing: "No reports yet". */
  title: React.ReactNode
  /** Why, or what would fill it, in a line under the title. */
  description?: React.ReactNode | undefined
  /** A mark above the words, which the style sizes and frames, or draws its own picture in place of. */
  icon?: React.ReactNode | undefined
  /** The way forward: a Button or two. */
  children?: React.ReactNode | undefined
  /** Where it sits in a layout (a height, a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Empty: EmptyProps
  }
}
