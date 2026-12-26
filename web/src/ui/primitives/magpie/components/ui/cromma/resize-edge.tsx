import { clsx } from 'clsx'

import type { ResizeEdgeProps } from '../contract/resize-edge'
import { useResizeEdge } from '../contract/resize-edge'

// The gap a pane is made wider or narrower by, drawn by styles/cromma/parts/resize-edge.css: the
// sidebar's and a SplitPage's side panel's.

export function ResizeEdge(props: ResizeEdgeProps) {
  return <hr {...useResizeEdge(props)} className={clsx('cromma-resize-edge', props.className)} />
}
