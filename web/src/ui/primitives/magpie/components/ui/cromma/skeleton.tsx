import { clsx } from 'clsx'

import type { SkeletonProps } from '../contract/skeleton'

const SHAPES = {
  text: 'cromma-skeleton-text',
  round: 'cromma-skeleton-round',
}

/**
 * The contract's Skeleton, drawn by styles/cromma/components/skeleton.css as the placeholders of
 * CrommaCode's board: as wide as what holds it and 1em tall unless `className` sizes it. cromma's
 * own: `shape`, the corners of what it stands for, a line of words (`text`, unless given) or what
 * is fully round, a tag or a dot (`round`).
 */
export function Skeleton(props: SkeletonProps & { shape?: keyof typeof SHAPES | undefined }) {
  const { shape = 'text', className } = props
  return <span aria-hidden="true" className={clsx('cromma-skeleton', SHAPES[shape], className)} />
}
