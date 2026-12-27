import { ScrollArea as BaseScrollArea } from '@base-ui/react/scroll-area'
import { clsx } from 'clsx'

import type { Orientation } from '../contract/placement'
import type { ScrollAreaProps } from '../contract/scroll-area'
import { useScrollViewport } from '../contract/scroll-area'

// Where content scrolls inside the page, drawn by styles/cromma/parts/scroll-area.css: the
// browser's own scrolling under CrommaCode's thin bar, unseen until the pointer is over the area
// or it scrolls. Scrolling down, its content is let narrow below its widest line, rather than
// taking Base UI's `fit-content`: something wide that cannot break (a `<pre>`) would otherwise
// widen the area past what holds it. Scrolling across, its content keeps Base UI's
// `fit-content`, the width it scrolls through, and the area casts a shade over it from a side
// with more past it, whatever it is given, its words falling where they may; down, it fades so
// where it is given `fade`. Where it shades or fades, what the keyboard reaches in it is brought
// whole into view, clear of either, as the browser does not scroll what is already partly in
// sight.

const CONTENT_WIDTH = { vertical: { minWidth: 0 }, horizontal: undefined }

/** The contract's ScrollArea. */
export function ScrollArea(props: ScrollAreaProps) {
  const { orientation = 'vertical', fade = false, className, children } = props
  // Across, it is always shaded at its sides; down, it fades only as `fade` asks.
  const fades = orientation === 'vertical' && fade
  return (
    <Scroller
      orientation={orientation}
      viewport={{ ...useScrollViewport(props), className: clsx(fades && 'cromma-scroll-area-fade') }}
      className={className}
    >
      {children}
    </Scroller>
  )
}

/** The area as it is drawn, what scrolls in it (`viewport`) taking what its wearer gives it. */
export function Scroller(props: {
  orientation?: Orientation | undefined
  viewport: BaseScrollArea.Viewport.Props & { className?: string | undefined }
  className?: string | undefined
  children: React.ReactNode
}) {
  const { orientation = 'vertical', viewport, className, children } = props
  return (
    <BaseScrollArea.Root
      className={clsx('cromma-scroll-area', orientation === 'horizontal' && 'cromma-scroll-area-across', className)}
    >
      <BaseScrollArea.Viewport {...viewport} className={clsx('cromma-scroll-area-viewport', viewport.className)}>
        <BaseScrollArea.Content style={CONTENT_WIDTH[orientation]} className="cromma-scroll-area-content">
          {children}
        </BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <BaseScrollArea.Scrollbar orientation={orientation} className="cromma-scroll-area-scrollbar">
        <BaseScrollArea.Thumb className="cromma-scroll-area-thumb" />
      </BaseScrollArea.Scrollbar>
    </BaseScrollArea.Root>
  )
}
