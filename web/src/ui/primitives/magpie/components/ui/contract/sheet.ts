import type { OverlayBodyProps, OverlayFooterProps, OverlayProps } from './overlay'

// What a sheet is in every style: Base UI's Drawer, a panel slid in over the page from one of
// its edges, holding a detail or a short task beside what was in view. Like a dialog it holds
// the keyboard's focus while it is open and leaves what is behind it inert, with its title, a
// close button named by `Labels.close`, and what the caller puts in it: a body, and a foot of
// the caller's own Buttons where it has actions. A swipe towards its edge asks to close it, as
// Escape, the close button and a press outside do, unless it is busy. It is controlled, as
// every overlay is (`overlay.ts`).

/** Which edge of the screen it slides in from, and is swiped back towards. */
export type SheetSide = 'left' | 'right'

/** A sheet: a title over a SheetBody, and a SheetFooter where it has actions. */
export interface SheetProps extends OverlayProps {
  /** `right` unless given. */
  side?: SheetSide | undefined
}

/** What a sheet shows, under its title, which scrolls when it outgrows the screen's height. */
export type SheetBodyProps = OverlayBodyProps

/** A sheet's foot, under its body: the caller's own Buttons. */
export type SheetFooterProps = OverlayFooterProps

declare module './components' {
  interface Contract {
    Sheet: SheetProps
    SheetBody: SheetBodyProps
    SheetFooter: SheetFooterProps
  }
}
