import { Popover as BasePopover } from '@base-ui/react/popover'
import { useRef } from 'react'

import { usePopupParts } from '../contract/overlay'
import type { PopoverProps } from '../contract/popover'
import { PopupAlign } from './popup-align'
import { PopupArea } from './popup-area'

// What a press opens beside its trigger, drawn by styles/cromma/components/popover.css as
// CrommaCode's sound settings are: a menu's card, 4px off its trigger and in line with its end
// nearer the window's side, with a hairline over the buttons its parts end in.

/**
 * The trigger is Base UI's, drawn as the caller's button (`render`), so it keeps its own role
 * and name and gains `aria-expanded` and the `data-pressed` mark a Button reads to stay
 * pressed while the popover is open.
 */
export function Popover(props: PopoverProps) {
  const { trigger, children, 'aria-label': name, side = 'bottom', align, open, onOpenChange } = props
  const { root, popup } = usePopupParts(onOpenChange)
  const key = useRef<HTMLButtonElement>(null)
  return (
    <BasePopover.Root open={open} {...root}>
      <BasePopover.Trigger ref={key} render={trigger} />
      <BasePopover.Portal>
        <PopupAlign box={key}>
          {(nearer) => (
            <BasePopover.Positioner
              side={side}
              align={align ?? nearer}
              sideOffset={4}
              className="cromma-menu-positioner"
            >
              <BasePopover.Popup {...popup} aria-label={name} className="cromma-menu-surface cromma-popover">
                <PopupArea>
                  <div className="cromma-popover-parts">{children}</div>
                </PopupArea>
              </BasePopover.Popup>
            </BasePopover.Positioner>
          )}
        </PopupAlign>
      </BasePopover.Portal>
    </BasePopover.Root>
  )
}
