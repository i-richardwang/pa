import type { TruncateProps } from '../contract/truncate'
import { TruncateRoot, truncateProps, useWraps } from '../contract/truncate'
import { TOOLTIP_DELAYS, TooltipCard } from './tooltip'

// Words cut short where they run past their room, drawn by styles/cromma/components/truncate.css,
// and shown whole in cromma's tooltip while they are.

/**
 * The contract's Truncate: its words cut short with an ellipsis where they run past their line
 * (or `lines`), shown whole in cromma's tooltip while they are. In a TruncateTrigger, its tooltip
 * shows them.
 */
export function Truncate({ children, lines = 1 }: TruncateProps) {
  const wraps = useWraps()
  const words = (
    <span
      {...truncateProps(lines, wraps !== false)}
      style={lines > 1 ? ({ '--cromma-truncate-lines': lines } as React.CSSProperties) : undefined}
      className="cromma-truncate"
    >
      {children}
    </span>
  )
  return wraps === null ? <TruncateTrigger wraps>{words}</TruncateTrigger> : words
}

/**
 * A control holding a Truncate among its other parts (an icon, a chevron), or what holds several
 * (a card, a row), which shows the Truncates' words whole while they are cut: the tooltip opens
 * from the whole of it, after the rest a tooltip waits for, and on the keyboard's focus. Where
 * nothing can hover, the words wrap whole if it `wraps` (TruncateRoot's). It passes on the
 * props and the ref it is handed.
 */
export function TruncateTrigger(props: Omit<React.ComponentProps<typeof TruncateRoot>, 'card'>) {
  return (
    <TruncateRoot
      {...TOOLTIP_DELAYS}
      {...props}
      card={(words, anchor) => (
        <TooltipCard anchor={anchor}>
          {words.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines are places in the card, in the order of the words cut
            <span key={index} className="cromma-truncate-whole">
              {line}
            </span>
          ))}
        </TooltipCard>
      )}
    />
  )
}
