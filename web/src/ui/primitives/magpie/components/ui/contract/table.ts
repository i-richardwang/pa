import { Children, useCallback, useLayoutEffect, useRef } from 'react'

// A table of rows read across several columns, in every style. Base UI has no table, so it is
// the page's own table elements, dressed: to a screen reader it is a table, its first row the
// column headers, and each row's cells are read with the header above them. It is composed,
// the caller writing its column names (TableHead) and its rows (TableRow of TableCells), so a
// cell holds anything: a figure, a link, a control. It shows every row it is given; a long list
// is paged by its owner, through `foot` (`usePagedRows` holds the page). A cell's text stays on
// one line, and a table wider than its frame scrolls sideways inside it, so its columns keep
// their shape at any width; as every scroll body is, it is reached by the keyboard while it
// does, so a reader with no pointer scrolls it with the arrow keys. A column its owner can
// sort by says how it is sorted on its header (`aria-sort`), and its name is a button that
// asks for another order; the owner sorts the rows. How it is framed, ruled and spaced, and
// how a sort is drawn, are the style's.
//
// Its columns are laid out from what they hold, until one of them is given its `width` (on its
// TableHead). Then every column keeps the width given it, so the columns stand still from page
// to page and order to order, whatever the rows hold; the columns given none share what is
// left, each at least eight characters wide (twelve where nothing can hover, and a name wraps
// whole) or the `least` its TableHead says, where what it holds needs more (a rank before a
// name), and the table scrolls sideways where its frame is narrower than all that, rather than
// squeeze them. A cell's words longer than their column are cut short and shown whole on
// demand, as a Truncate's are: a cell of words is drawn as one, and words among other things in
// a cell are given one by its caller. A table that is paged or sorted gives the other columns (a
// state, figures, dates, actions) their widths and leaves the one it is read by (a name, a
// description) to fill; a short table of a few rows, given none, is laid out as its words are.
// Its skeleton, given the same column names, keeps the same columns.
//
// A column its rows can be read without is `secondary`: it is left out where the table has no
// room for all its columns at the widths given them, so the others keep theirs, and the last one
// still shown ends where the table's last column does. So a table scrolls only where it has no
// room for the columns it cannot be read without, whatever widths its owner gives; one that is
// read across them all (a figure for each of many things) marks none, and scrolls. A width is
// the column's whole, its cells' padding and all.

/** A name for the table, where it needs one of its own: what a screen reader calls it. */
interface TableName {
  /** Its name, said as the table is reached. */
  'aria-label'?: string | undefined
  /** The id of what names it on the page, such as the heading over it, in place of `aria-label`. */
  'aria-labelledby'?: string | undefined
}

export interface TableProps extends TableName {
  /** Its column names: a TableHead for each column, in the order of the cells under them. */
  head: React.ReactNode
  /** Its rows: a TableRow for each, with a key. Every one is shown. */
  children: React.ReactNode
  /** What is said in its place while it has no rows; the column names go with the table, as there is nothing under them. */
  empty: React.ReactNode
  /** What stands under the rows, inside the table's frame: a total, or the controls that page a long list. Not shown while it has no rows. */
  foot?: React.ReactNode | undefined
}

/** A length a column is measured in (`120px`, `8rem`, `12ch`). */
export type ColumnLength = `${number}${'px' | 'rem' | 'em' | 'ch' | 'ic'}`

/** A column's width, its cells' padding and all: a length or a share of the table's (`22%`). */
export type ColumnWidth = ColumnLength | `${number}%`

/**
 * How many placeholder rows a TableSkeleton holds at most: a screen's worth, which is also all
 * that is seen at first of a longer page.
 */
export const SKELETON_ROWS = 10

/**
 * What a TableSkeleton gives the root of the table it draws, out of reach of assistive
 * technology, the pointer and the keyboard, even where it scrolls. It draws no box round that,
 * so it stands in a frame (docs/contract.md, Frames) where the table to come does.
 */
export const OUT_OF_REACH = { 'aria-hidden': true, inert: true } as const

/**
 * A table while its rows load: the same frame and column names over placeholder rows, so
 * nothing moves when the rows arrive. As a Skeleton is, it is hidden from assistive technology;
 * that the rows are on their way is said by the region it fills (`aria-busy`).
 */
export interface TableSkeletonProps {
  /** The column names of the table it stands for. */
  head: React.ReactNode
  /** How many rows are coming; it holds that many, up to `SKELETON_ROWS`. */
  rows: number
  /** The cells of one row, each holding a Skeleton the size of what the column holds. */
  children: React.ReactNode
}

/** One row of the table, holding a TableCell for each column. */
export interface TableRowProps {
  children: React.ReactNode
}

/**
 * What a column is, said on its TableHead and on each of its cells: a column of figures
 * (`numeric`) stands at its far end, in digits of one width so they line up, any other at its
 * start; one its rows can be read without (`secondary`) gives its room to the others where the
 * table has none for them all.
 */
interface TableColumn {
  /** The column holds figures. */
  numeric?: boolean | undefined
  /**
   * The rows can be read without the column, so it is left out where the table has no room for
   * all its columns, to assistive technology too. Never the first, which names its row, nor one
   * a cell spans with others (`colSpan`).
   */
  secondary?: boolean | undefined
}

/** How the rows stand by a column: the values rising, falling, or in no order of its. */
export type TableSort = 'ascending' | 'descending' | 'none'

/** A column's name, in the table's first row: a column header to a screen reader. */
export interface TableHeadProps extends TableColumn {
  children?: React.ReactNode | undefined
  /**
   * The column's width, which it keeps whatever its rows hold: given on any column, the table is
   * laid out by the widths given, those given none sharing what is left.
   */
  width?: ColumnWidth | undefined
  /**
   * The least room the column keeps for what its cells hold, where that is more than the eight
   * characters a column keeps unasked: a rank before a name, a line under it. For a column given
   * no `width`, which takes what the others leave: where the table has no room for this much, it
   * leaves its secondary columns out, and scrolls once it has none of those to leave.
   */
  least?: ColumnLength | undefined
  /** How the rows are sorted by this column, said on its header; `none` where they are sorted by another. */
  sort?: TableSort | undefined
  /**
   * The rows are asked for in another order by this column: given, its name is a button that
   * asks. Which order comes next (rising, falling, back to none) is the owner's.
   */
  onSort?: (() => void) | undefined
}

/**
 * What a TableHead puts on its header for the room its column is given: its `width`, and the
 * mark a style lays the table out by; or, given none, its `least`, in the custom property the
 * style keeps a column's least width in (`property`), and the mark of a column that says its own.
 */
export function columnRoomProps({ width, least }: Pick<TableHeadProps, 'width' | 'least'>, property: `--${string}`) {
  if (width !== undefined) return { style: { width }, 'data-width': '' }
  if (least !== undefined) return { style: { [property]: least } as React.CSSProperties, 'data-least': '' }
  return {}
}

/** The mark on a table while it has no room for all its columns. */
const NARROW = 'data-narrow'

/** What a table scrolls sideways in: the nearest element round it that scrolls across. */
function scrollerOf(table: HTMLElement) {
  for (let parent = table.parentElement; parent; parent = parent.parentElement) {
    const { overflowX } = getComputedStyle(parent)
    if (overflowX === 'auto' || overflowX === 'scroll') return parent
  }
  return null
}

/**
 * Whether a table laid out with every column has room for them all in what scrolls it: none runs
 * past its edge, and none given a share of the table (`22%`) is narrower than that share, as the
 * browser makes one where the others' widths leave it less. A pixel's rounding is not less.
 */
function hasRoom(table: HTMLTableElement, scroller: HTMLElement) {
  if (scroller.scrollWidth - scroller.clientWidth > 1) return false
  const whole = table.getBoundingClientRect().width
  return [...(table.tHead?.rows[0]?.cells ?? [])].every((name) => {
    const share = name.style.width.endsWith('%') ? Number.parseFloat(name.style.width) / 100 : 0
    return name.getBoundingClientRect().width > whole * share - 1
  })
}

/** Marks a table while it has no room for all its columns. One with none to leave out is never asked. */
function mark(table: HTMLTableElement) {
  const scroller = scrollerOf(table)
  table.removeAttribute(NARROW)
  if (scroller && table.querySelector(':scope > thead > tr > [data-secondary]'))
    table.toggleAttribute(NARROW, !hasRoom(table, scroller))
}

/**
 * Marks the table the returned ref is put on (`data-narrow`) while what scrolls it has no room
 * for all its columns, where its style leaves the `secondary` ones out.
 *
 * It is measured with the mark taken off, so what the mark changes cannot change whether the
 * table carries it: the answer is the same however often it is asked, so its columns neither
 * flicker nor stay out past need. It is asked before the table is painted, first and each time
 * it is drawn again, with other columns or other rows; and as it or what scrolls it changes size
 * (the window narrowing, the type arriving), on the frame after: the mark changes sizes the
 * browser is reporting just then, which it would take for a loop.
 */
export function useColumnRoom() {
  const drawn = useRef<HTMLTableElement | null>(null)
  useLayoutEffect(() => {
    if (drawn.current) mark(drawn.current)
  })
  return useCallback((table: HTMLTableElement | null) => {
    drawn.current = table
    if (!table) return
    let frame = 0
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => mark(table))
    })
    resized.observe(table)
    const scroller = scrollerOf(table)
    if (scroller) resized.observe(scroller)
    return () => {
      drawn.current = null
      resized.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
}

/** Whether what a cell holds is words alone (text, figures), which it draws as a Truncate's. */
export function isWords(children: React.ReactNode) {
  const parts = Children.toArray(children)
  return parts.length > 0 && parts.every((part) => typeof part === 'string' || typeof part === 'number')
}

/** Whether a column header says how it is sorted: where its owner sorts by it, or can. */
export const isSortable = ({ sort, onSort }: Pick<TableHeadProps, 'sort' | 'onSort'>) =>
  sort !== undefined || onSort !== undefined

/**
 * A cell of a row, read with its column's name. Words alone (text, a figure) are drawn as a
 * Truncate's: cut short and shown whole on demand, where their column is narrower than they are.
 */
export interface TableCellProps extends TableColumn {
  children?: React.ReactNode | undefined
  /** How many columns it spans, as a cell standing for a whole row's worth does. */
  colSpan?: number | undefined
}

declare module './components' {
  interface Contract {
    Table: TableProps
    TableCell: TableCellProps
    TableHead: TableHeadProps
    TableRow: TableRowProps
    TableSkeleton: TableSkeletonProps
  }
}
