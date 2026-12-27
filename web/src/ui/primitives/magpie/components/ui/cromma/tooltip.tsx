import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'

import { keyShortcuts, useKeys } from '../contract/kbd'
import type { Side } from '../contract/placement'
import type { TooltipProps } from '../contract/tooltip'
import { useTooltipParts } from '../contract/tooltip'

// A short label, drawn by styles/cromma/components/tooltip.css as CrommaCode's: a small plain
// card in the ink, its words in the ground's colour, 6px off what it describes. A shortcut follows
// the words, fainter. It opens once the pointer has rested on what it describes for 600ms, or as
// the keys bring the focus there, not on a focus given back.

/**
 * How long the pointer rests before it opens, and lingers after leaving before it goes: not at
 * all. Each trigger is given both (a Truncate's too), as Base UI takes them from the trigger.
 */
export const TOOLTIP_DELAYS = { delay: 600, closeDelay: 0 }

/**
 * The element it describes is Base UI's trigger, drawn as that element (`render`), so it keeps
 * its own role, name and behaviour and gains only what opens the tooltip. A tooltip opened
 * within 300ms of another closing skips the wait (UiProvider's Tooltip.Provider).
 */
export function Tooltip(props: TooltipProps) {
  const { content, side = 'top', keys, children } = props
  const { root } = useTooltipParts()
  return (
    <BaseTooltip.Root {...root}>
      <BaseTooltip.Trigger {...TOOLTIP_DELAYS} aria-keyshortcuts={keys && keyShortcuts(keys)} render={children} />
      <TooltipCard side={side}>
        {content}
        {keys && <Shortcut keys={keys} />}
      </TooltipCard>
    </BaseTooltip.Root>
  )
}

/** The keys that do what the element does, named as a Kbd names them, without its cap. */
function Shortcut({ keys }: { keys: readonly string[] }) {
  const { spoken } = useKeys(keys)
  return <span className="cromma-tooltip-keys">{spoken}</span>
}

/**
 * The card a tooltip shows, and a Truncate's words whole: on `side` of what it describes, or of
 * `anchor` where that is not all of it (the words cut in a row), and on the opposite side
 * wherever the window ends too soon.
 */
export function TooltipCard(props: {
  side?: Side | undefined
  anchor?: BaseTooltip.Positioner.Props['anchor']
  children: React.ReactNode
}) {
  const { side = 'top', anchor, children } = props
  return (
    <BaseTooltip.Portal>
      <BaseTooltip.Positioner side={side} anchor={anchor} sideOffset={6} className="cromma-tooltip-positioner">
        <BaseTooltip.Popup className="cromma-tooltip">{children}</BaseTooltip.Popup>
      </BaseTooltip.Positioner>
    </BaseTooltip.Portal>
  )
}
