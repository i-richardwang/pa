import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { clsx } from 'clsx'

import type { CardGridProps, CardLinkProps, CardProps, CardSkeletonProps, Unavailable } from '../contract/card'
import { frame } from '../contract/frame'
import { Skeleton } from './skeleton'
import { TORN, TORN_PIECE, TornPieces } from './torn'
import { Truncate, TruncateTrigger } from './truncate'

// Cards, drawn by styles/cromma/components/card.css as CrommaCode's board draws a suggestion: torn paper
// (torn.tsx), its name over its quiet line on the first piece and what it holds on the next,
// framed by it (docs/contract.md, Frames). The name stands on two lines at most and the quiet line
// on one, each cut where it runs past them and shown whole on demand (Truncate).

/** The cards side by side, in as many columns at least 240px wide as fit. */
export function CardGrid(props: CardGridProps) {
  return (
    <ul aria-label={props['aria-label']} className="cromma-card-grid">
      {props.children}
    </ul>
  )
}

/** The contract's Card. */
export function Card(props: CardProps) {
  const { title, description, unavailable, children } = props
  // Its cut words are shown whole from the whole card, which its title's link covers.
  return (
    <TruncateTrigger wraps>
      <li className={clsx(TORN, 'cromma-card')}>
        <TornPieces>
          <div className={clsx(TORN_PIECE, 'cromma-card-heading')}>
            <h3 className="cromma-card-title">
              <Truncate lines={2}>{title}</Truncate>
            </h3>
            {description && (
              <p className="cromma-card-description">
                <Truncate>{description}</Truncate>
              </p>
            )}
          </div>
          {unavailable ? (
            <CardUnavailable {...unavailable} />
          ) : (
            children && (
              <div {...frame('inset')} className={clsx(TORN_PIECE, 'cromma-card-body')}>
                {children}
              </div>
            )
          )}
        </TornPieces>
      </li>
    </TruncateTrigger>
  )
}

/** The way to the page a card stands for, as its name: its hit area the whole card. */
export function CardLink(props: CardLinkProps) {
  const { render, ...rest } = props
  return useRender({
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>({ className: 'cromma-card-link' }, rest),
  })
}

/** A card while it is read, torn as it will be: a bar for its name and one for its quiet line, over what its caller holds. */
export function CardSkeleton(props: CardSkeletonProps) {
  return (
    <li aria-hidden="true" className={clsx(TORN, 'cromma-card')}>
      <TornPieces>
        <div className={clsx(TORN_PIECE, 'cromma-card-heading')}>
          <div className="cromma-card-title cromma-card-skeleton-line">
            <Skeleton className="cromma-card-skeleton-title" />
          </div>
          <div className="cromma-card-description cromma-card-skeleton-line">
            <Skeleton className="cromma-card-skeleton-description" />
          </div>
        </div>
        {props.children && <div className={clsx(TORN_PIECE, 'cromma-card-body')}>{props.children}</div>}
      </TornPieces>
    </li>
  )
}

/** In place of what it cannot show, on its second piece: what is wrong, quietly, and the way to put it right at the line's end, over the card's link. */
function CardUnavailable({ reason, action }: Unavailable) {
  return (
    <div className={clsx(TORN_PIECE, 'cromma-card-body cromma-card-unavailable')}>
      <p className="cromma-card-reason">{reason}</p>
      {action}
    </div>
  )
}
