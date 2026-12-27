import type { SheetProps } from '../contract/sheet'
import { EdgePanel, OverlayBody, OverlayFooter } from './overlay'

// Sheets, drawn by styles/cromma/components/sheet.css: a dialog's card (overlay.tsx) the window's
// height, slid in from its side.

/** A modal card at the window's `side`, which a swipe towards that edge asks to close. */
export function Sheet(props: SheetProps) {
  const { side = 'right', ...rest } = props
  return <EdgePanel {...rest} edge={side} className="cromma-sheet" />
}

/** What a sheet shows, the card's body: it takes the height the card has left, and scrolls inside it. */
export const SheetBody = OverlayBody

/** The sheet's foot, the card's: the caller's buttons, at its end. */
export const SheetFooter = OverlayFooter
