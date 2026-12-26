import { Button as BaseButton } from '@base-ui/react/button'
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { clsx } from 'clsx'

import type { RowButtonProps, RowLinkProps, RowListProps, RowListSkeletonProps, RowProps } from '../contract/row-list'
import { RowListRoot } from '../contract/row-list'
import { SectionEmpty } from './section'
import { keepsOwnSize } from './setting-row'

// The rows of a list, drawn by styles/cromma/components/row-list.css as CrommaCode's settings rows are
// (ruled-row.css), ruled by the card's hairline. A fact's name leads its row and what it is ends
// it, a step quieter; a control stands at the row's end as a SettingRow's does, in one
// column, or at its own size where it is inline and given no `width`. A row that opens what it
// stands for lights as a table's does.

/** With no rows, it says `empty` where they would start, or is not drawn. */
export function RowList(props: RowListProps) {
  return <RowListRoot {...props} className="cromma-row-list" Empty={SectionEmpty} />
}

/** What the row holds, as a fact (its name, then what it is) or as it is given, with the control at its end. */
export function Row(props: RowProps) {
  const { label, control, width, inline = false, children } = props
  const fact = label !== undefined
  const ownSize = fact || keepsOwnSize(inline, width)
  return (
    <li
      className={clsx(
        'cromma-ruled-row cromma-row',
        fact && 'cromma-row-fact',
        control && (ownSize ? 'cromma-ruled-row-own' : 'cromma-ruled-row-stacks'),
      )}
    >
      {fact ? (
        <>
          <span className="cromma-row-label">
            <span className="cromma-row-name">{label}</span>
          </span>
          <span className="cromma-row-value">{children}</span>
        </>
      ) : (
        <div className="cromma-row-content">{children}</div>
      )}
      {control && <div className="cromma-ruled-row-end cromma-row-end">{control}</div>}
    </li>
  )
}

/** The list while its rows are read: `rows` rows laid out as a Row is, each holding the skeletons in `children`. */
export function RowListSkeleton(props: RowListSkeletonProps) {
  const { rows, ...row } = props
  return (
    <ul aria-hidden="true" className="cromma-row-list">
      {Array.from({ length: rows }, (_, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a skeleton's entries are places, not items; they never move
        <Row key={index} {...row} />
      ))}
    </ul>
  )
}

/** The way into what a row opens: a button whose hit area is the whole row, which lights under the pointer and is ringed while it has the keyboard. */
export function RowButton(props: RowButtonProps) {
  return <BaseButton {...props} className="cromma-row-target" />
}

/** The way to the page a row stands for: a link whose hit area is the whole row, or a Table's whole row. */
export function RowLink(props: RowLinkProps) {
  const { render, ...rest } = props
  return useRender({ defaultTagName: 'a', render, props: mergeProps<'a'>({ className: 'cromma-row-target' }, rest) })
}
