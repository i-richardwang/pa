// The small glyphs CrommaCode's controls are marked with: drawn on a 24px grid with a thin round
// stroke, in the colour of the words round them. What holds one sets it in an element of its own,
// which its sheet sizes and colours it through. Each says nothing: what holds it is named.

/** A glyph of the set by its path: one a single component draws is written there. */
export function Glyph({ d }: { d: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={d} />
    </svg>
  )
}

/** Where one searches. */
export const SearchGlyph = () => <Glyph d="m21 21-4.3-4.3M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0" />

/** What is chosen in a list. */
export const TickGlyph = () => <Glyph d="m6.4 12.4 4.2 5.4 7-11.6" />

/** What closes, clears or takes away. */
export const CrossGlyph = () => <Glyph d="m6 6 12 12M18 6 6 18" />

/** What opens a list under it. */
export const ChevronDownGlyph = () => <Glyph d="m6 9 6 6 6-6" />

/** A step back. */
export const ChevronLeftGlyph = () => <Glyph d="m15 18-6-6 6-6" />

/** A step on, and what opens beside its row. */
export const ChevronRightGlyph = () => <Glyph d="m9 18 6-6-6-6" />
