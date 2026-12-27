import type { Tooltip } from '@base-ui/react/tooltip'
import { useEffect } from 'react'

import type { Side } from './placement'

/**
 * A short visual label for what is under the pointer or has the keyboard's focus, in every
 * style: Base UI's Tooltip, which a style dresses. It is for sighted readers only, shown on a
 * rest of the pointer or as the keys bring the focus to what it describes (`useTooltipParts`),
 * gone on Escape or when either leaves, and never reaches a screen reader or a touch screen. So
 * what it describes is named on its own (its text, or an `aria-label` that says what the
 * tooltip says), and nothing a reader must know is left to it.
 */
export interface TooltipProps {
  /** What it shows: a few words, which may wrap. */
  content: React.ReactNode
  /**
   * The one element it describes, which it opens from and which keeps its own role, name and
   * behaviour: a Button, a link, a native element. A component given here passes on the props
   * and the ref it is handed to the element it draws.
   */
  children: React.ReactElement
  /** `top` unless given. */
  side?: Side | undefined
  /**
   * The shortcut that does what the element does, its keys named as a Kbd's are. The element
   * says it to assistive technology (`aria-keyshortcuts`); whether the tooltip also shows it is
   * the style's. Listening for the keys is the app's.
   */
  keys?: readonly string[] | undefined
}

/**
 * The keys that move the focus from one control to another: Tab, with Shift or without, and the
 * arrows, Home and End, which move it within a toolbar, a group or a menu bar.
 */
const MOVING_KEYS = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])

/**
 * Whether a key that moves the focus is down. The focus it moves arrives while it is: the
 * browser moves it as the key goes down, a toolbar a moment after. So a focus that arrives then
 * is the reader's going there; one that arrives otherwise was given.
 */
let moving = false

/** Hears a key go down or up, or the window lose the focus, which no key's release then reaches. */
function heed(event: Event) {
  moving = event instanceof KeyboardEvent && event.type === 'keydown' && MOVING_KEYS.has(event.key)
}

/** Whether the keys are heard yet: once, for every tooltip on the page, from the first that is drawn. */
let heeding = false

/**
 * Listens on the window, to the keys as they reach the page, before anything in it acts on them,
 * and to the blur of the window alone: one that captured would hear too the blur of what Tab
 * leaves, before the focus arrives where it goes.
 */
function heedKeys() {
  if (heeding) return
  heeding = true
  window.addEventListener('keydown', heed, true)
  window.addEventListener('keyup', heed, true)
  window.addEventListener('blur', heed)
}

/**
 * What a style gives Base UI's Tooltip parts: `root` for the Root, the caller's `onOpenChange`
 * heard through it where it has one. Base UI opens a tooltip on any focus that shows a ring, so
 * as given, a tooltip opens on its element
 * when the focus is handed back to it: as a menu, a popover, a dialog or a confirm it opened
 * closes, as the window comes back, or as a script puts it there. The reader has just used that
 * element, and its words would cover what is next to it and take the next Escape. So it opens
 * on focus only while a key that moves the focus is down (Tab, or the arrows in a group), and
 * a focus given any other way shows the element's ring alone. Moving away and back, or the
 * pointer resting on it, opens it as ever.
 */
export function useTooltipParts<Details extends Tooltip.Root.ChangeEventDetails>(
  onOpenChange?: ((open: boolean, details: Details) => void) | undefined,
) {
  useEffect(heedKeys, [])
  return {
    root: {
      onOpenChange: (open: boolean, details: Details) => {
        if (open && details.reason === 'trigger-focus' && !moving) details.cancel()
        else onOpenChange?.(open, details)
      },
    },
  }
}

declare module './components' {
  interface Contract {
    Tooltip: TooltipProps
  }
}
