import type { Button } from '@base-ui/react/button'
import type { useRender } from '@base-ui/react/use-render'

import { hasContent, hasNoChildren } from './content'
import type { SectionEmptyProps } from './section'
import type { SettingWidth } from './setting-row'

// The rows of a list in a Section's card, in every style: a list to assistive technology, its
// rows what the caller lays in them, a fact's name and value, or a name with a control beside
// it. A row that opens what it stands for holds the one way in, a RowButton or a RowLink,
// whose hit area is stretched over the whole row (a Table's row too), which is lit while it
// has the keyboard. With no rows the list says so where they would start, as a SectionEmpty;
// while they are read, a RowListSkeleton holds their place. How the rows are set apart, how far
// in they stand and how they are lit are the style's.

export interface RowListProps {
  /** The rows are in an order that means something (newest first, a ranking): an `<ol>`. */
  ordered?: boolean | undefined
  /** What is said where the rows would start while there are none; with nothing to say, nothing is drawn. */
  empty?: React.ReactNode | undefined
  /** Rows. */
  children: React.ReactNode
}

/**
 * One row. What it holds is `children`, laid out by the caller; given a `label`, the row is a
 * fact, its name leading and `children` its value at the end; given a `control`, `children`
 * are what the control acts on, its name, with the control beside it (under it on a narrow
 * card).
 */
export interface RowProps {
  children: React.ReactNode
  /** A fact's name, leading the row; `children` is what it is. */
  label?: React.ReactNode | undefined
  /** A control acting on what the row stands for (a select, a switch, a small button), at the row's end. */
  control?: React.ReactNode | undefined
  /** The kind of control beside the name, which sets its width as a SettingRow's `width`. */
  width?: SettingWidth | undefined
  /** A small control (a button, a switch) at the row's end, as a SettingRow's `inline`. */
  inline?: boolean | undefined
}

/**
 * The way into what a row opens (a dialog, a panel): Base UI's button, its hit area stretched
 * over the whole row. `children` is what the row says of what it opens, its name first.
 */
export interface RowButtonProps
  extends Omit<Button.Props, 'className' | 'style' | 'render' | 'nativeButton' | 'focusableWhenDisabled' | 'children'> {
  children: React.ReactNode
}

/**
 * The way to the page a row stands for: an `<a>` (`href`), or the router's link in its place
 * (`render`), its hit area stretched over the whole row, in a RowList or a Table.
 */
export interface RowLinkProps extends Omit<useRender.ComponentProps<'a'>, 'className' | 'style' | 'children'> {
  children: React.ReactNode
}

/**
 * A RowList while its rows are read, hidden from assistive technology: `rows` rows, each laid
 * out as a Row is (`label`, `control`, `width`, `inline`) and holding the skeletons in
 * `children`.
 */
export interface RowListSkeletonProps extends RowProps {
  rows: number
}

/**
 * A style's RowList is made of this: the rows in a list with the style's `className`, an `<ol>`
 * where `ordered`; with none, `empty` in the style's SectionEmpty (`Empty`), or nothing where
 * there is nothing to say.
 */
export function RowListRoot(
  props: RowListProps & { className: string; Empty: React.ComponentType<SectionEmptyProps> },
) {
  const { ordered = false, empty, className, Empty, children } = props
  if (hasNoChildren(children)) return hasContent(empty) ? <Empty>{empty}</Empty> : null
  const List = ordered ? 'ol' : 'ul'
  return <List className={className}>{children}</List>
}

declare module './components' {
  interface Contract {
    Row: RowProps
    RowButton: RowButtonProps
    RowLink: RowLinkProps
    RowList: RowListProps
    RowListSkeleton: RowListSkeletonProps
  }
}
