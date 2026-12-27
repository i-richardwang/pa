import { Button as BaseButton } from '@base-ui/react/button'
import { clsx } from 'clsx'

import { hasContent, hasNoChildren } from '../contract/content'
import { frame } from '../contract/frame'
import type { TableCellProps, TableHeadProps, TableProps, TableRowProps, TableSkeletonProps } from '../contract/table'
import { columnRoomProps, isSortable, isWords, OUT_OF_REACH, SKELETON_ROWS, useColumnRoom } from '../contract/table'
import { ChevronDownGlyph } from './glyphs'
import { ScrollArea } from './scroll-area'
import { Truncate, TruncateTrigger } from './truncate'

// The contract's table, drawn by styles/cromma/components/table.css as CrommaCode's usage page
// draws its two: on open ground, the box its usage windows are listed in, let into the page, with
// a band of column names over the rows; inside a frame, which draws the edge, the plain rows its
// models are listed in, ruled by hairlines. Wider than what holds it, it scrolls sideways in a
// ScrollArea, its foot standing still under the rows.

/** The contract's Table. With no rows it says `empty` alone, where they would be. */
export function Table(props: TableProps) {
  return <Drawn {...props} />
}

/** The table, on a root given `root` besides. */
function Drawn(props: TableProps & { root?: typeof OUT_OF_REACH }) {
  const { root, head, empty, foot, children, ...name } = props
  const columns = useColumnRoom()
  return (
    <div {...root} className="cromma-table">
      {hasNoChildren(children) ? (
        <div className="cromma-table-empty">{empty}</div>
      ) : (
        <>
          <ScrollArea orientation="horizontal" className="cromma-table-scroll">
            <table ref={columns} {...name} {...frame('rows')} className="cromma-table-grid">
              <thead>
                <tr>{head}</tr>
              </thead>
              <tbody>{children}</tbody>
            </table>
          </ScrollArea>
          {hasContent(foot) && <div className="cromma-table-foot">{foot}</div>}
        </>
      )}
    </div>
  )
}

/**
 * The contract's TableSkeleton: the table's column names over `rows` rows of `children`, at most
 * `SKELETON_ROWS`, out of reach (`OUT_OF_REACH`).
 */
export function TableSkeleton({ head, rows, children }: TableSkeletonProps) {
  return (
    <Drawn root={OUT_OF_REACH} head={head} empty={null}>
      {Array.from({ length: Math.min(rows, SKELETON_ROWS) }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a skeleton's rows are places, not items; they never move
        <TableRow key={index}>{children}</TableRow>
      ))}
    </Drawn>
  )
}

/**
 * The contract's TableRow, showing its cells' cut words whole, as a link may stretch its hit area
 * over it (TruncateTrigger).
 */
export function TableRow({ children }: TableRowProps) {
  return (
    <TruncateTrigger wraps>
      <tr className="cromma-table-row">{children}</tr>
    </TruncateTrigger>
  )
}

/**
 * The contract's TableHead. A column sorted by, or to sort by, says so (`aria-sort`), and its name
 * is a button across the whole head that asks for the next order, with a chevron after it, or
 * before it over figures, which the name ends in line with: pointing up while the rows rise and
 * down while they fall, and unseen while they are in no order of the column's until the pointer
 * or the keyboard is on the name.
 */
export function TableHead(props: TableHeadProps) {
  const { numeric = false, secondary = false, width, least, children, sort, onSort } = props
  const sortable = isSortable({ sort, onSort })
  const order = sort ?? 'none'
  const name = (
    <>
      <Truncate>{children}</Truncate>
      {sortable && (
        <span aria-hidden="true" data-sort={order} className="cromma-table-order">
          <ChevronDownGlyph />
        </span>
      )}
    </>
  )
  return (
    <th
      scope="col"
      aria-sort={sortable ? order : undefined}
      data-secondary={secondary || undefined}
      {...columnRoomProps({ width, least }, '--cromma-table-column-least')}
      className={clsx('cromma-table-cell', numeric && 'cromma-table-cell-numeric')}
    >
      {onSort ? (
        <TruncateTrigger wraps>
          <BaseButton onClick={onSort} className="cromma-table-name cromma-table-sort">
            {name}
          </BaseButton>
        </TruncateTrigger>
      ) : (
        <span className="cromma-table-name">{name}</span>
      )}
    </th>
  )
}

/** The contract's TableCell; words alone are a Truncate's. */
export function TableCell({ numeric = false, secondary = false, colSpan, children }: TableCellProps) {
  return (
    <td
      colSpan={colSpan}
      data-secondary={secondary || undefined}
      className={clsx('cromma-table-cell', numeric && 'cromma-table-cell-numeric')}
    >
      <div>{isWords(children) ? <Truncate>{children}</Truncate> : children}</div>
    </td>
  )
}
