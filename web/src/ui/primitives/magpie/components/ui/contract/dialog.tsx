import { createContext, useState } from 'react'

import type { ButtonVariant } from './button'
import type { OverlayBodyProps, OverlayControl, OverlayFooterProps, OverlayProps } from './overlay'
import { useDismissibleParts } from './overlay'

// What a dialog is in every style: Base UI's Dialog, a window over the page that holds the
// keyboard's focus while it is open and leaves what is behind it inert, with its title, a
// close button named by `Labels.close`, and what the caller puts in it: a body, and a foot of
// the caller's own Buttons where it has actions. It takes the focus itself as it opens, as a
// sheet and a drawer do. A confirm, the one question that must be answered before something
// goes ahead, is Base UI's AlertDialog, given as one set of props, which gives Cancel the
// focus. Each is controlled, as every overlay is (`overlay.ts`). A dialog holding a DialogForm
// (`form.tsx`) refuses a press outside while the form is in it.

/** How wide a dialog is: a form in one column or a few rows (`md`), a table, figures or two columns (`lg`). */
export type DialogSize = 'md' | 'lg'

/** A dialog: a title over a DialogBody, and a DialogFooter where it has actions. */
export interface DialogProps extends OverlayProps {
  /** `md` unless given. */
  size?: DialogSize | undefined
}

/** What a dialog shows, under its title, which scrolls when it outgrows the window. */
export type DialogBodyProps = OverlayBodyProps

/** A dialog's foot, under its body: the caller's own Buttons. */
export type DialogFooterProps = OverlayFooterProps

/** How a confirm's action looks: the one action (`primary`), or one that cannot be undone (`danger`). */
export type ConfirmDialogVariant = Extract<ButtonVariant, 'primary' | 'danger'>

/**
 * Asks once more before something goes ahead: Base UI's AlertDialog, read out as an alert
 * dialog, which a press outside never answers. It holds the title, what will happen, and its
 * only two buttons: Cancel (`Labels.cancel`), which has the focus as it opens so that Enter
 * changes nothing, and the action. Escape answers it as Cancel does, asking to close, unless
 * it is busy.
 */
export interface ConfirmDialogProps extends OverlayControl {
  /** The question, as its heading and its name. */
  title: React.ReactNode
  /** What going ahead will do, read out with the question. */
  description?: React.ReactNode | undefined
  /** The action's words: what it does, in a few ("Delete project"). */
  confirmLabel: React.ReactNode
  /**
   * Called when the action is pressed. The confirm stays open until the app closes it, so it
   * can be `busy` while the work runs, and stay if the work fails.
   */
  onConfirm: () => void
  /** `primary` unless given. */
  variant?: ConfirmDialogVariant | undefined
}

/** Lets a DialogForm tell the dialog round it that it holds drafts. */
export const DialogDrafts = createContext<((held: boolean) => void) | null>(null)

/**
 * Round what a dialog holds, in each style's Dialog: `onHeld` hears whether a DialogForm in it
 * holds drafts, for the dialog to refuse a press outside while it does.
 */
export function DraftsScope(props: { onHeld: (held: boolean) => void; children: React.ReactNode }) {
  return <DialogDrafts value={props.onHeld}>{props.children}</DialogDrafts>
}

/**
 * What a style's Dialog gives Base UI's parts: `useDismissibleParts`', the Root refusing a press
 * outside while a DialogForm in it holds drafts as well, the Popup taking the focus itself as it
 * opens, as a sheet's and a drawer's do, so no control in it is lit (its ring, a tooltip) by
 * opening it, and `drafts` for the DraftsScope round what it holds.
 */
export function useDialogParts(props: OverlayControl & Pick<OverlayProps, 'disablePointerDismissal'>) {
  const [held, setHeld] = useState(false)
  const { root, outside, popup, panel } = useDismissibleParts({
    ...props,
    disablePointerDismissal: props.disablePointerDismissal === true || held,
  })
  return { root, outside, popup: { ...popup, initialFocus: panel }, drafts: { onHeld: setHeld } }
}

declare module './components' {
  interface Contract {
    ConfirmDialog: ConfirmDialogProps
    Dialog: DialogProps
    DialogBody: DialogBodyProps
    DialogFooter: DialogFooterProps
  }
}
