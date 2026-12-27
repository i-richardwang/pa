import { AlertDialog } from '@base-ui/react/alert-dialog'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { clsx } from 'clsx'
import { useRef } from 'react'

import type { ConfirmDialogProps, DialogProps, DialogSize } from '../contract/dialog'
import { DraftsScope, useDialogParts } from '../contract/dialog'
import type { DialogFormProps } from '../contract/form'
import { DialogFormRoot } from '../contract/form'
import { useLabels } from '../contract/labels'
import { useOverlayParts } from '../contract/overlay'
import { Button } from './button'
import { OverlayBody, OverlayFooter, OverlayHeader } from './overlay'

// Dialogs, drawn by styles/cromma/components/dialog.css: the card CrommaCode's dialogs are
// (overlay.tsx), in the middle of the window over the scrim.

const SIZES: Record<DialogSize, string | undefined> = {
  md: undefined,
  lg: 'cromma-dialog-lg',
}

/**
 * A modal over the page, 380px wide, 600px at `lg`. Escape, the close key and a press outside ask
 * to close, unless it is busy; a press outside does not while busy, under
 * `disablePointerDismissal` or while it holds a DialogForm.
 */
export function Dialog(props: DialogProps) {
  const { title, description, size = 'md', busy = false, children } = props
  const { root, outside, popup, drafts } = useDialogParts(props)
  return (
    <BaseDialog.Root {...root}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="cromma-overlay-backdrop" />
        <BaseDialog.Viewport {...outside} className="cromma-overlay-viewport cromma-dialog-viewport">
          <BaseDialog.Popup {...popup} className={clsx('cromma-overlay-card cromma-dialog', SIZES[size])}>
            <OverlayHeader parts={BaseDialog} title={title} description={description} busy={busy} />
            <DraftsScope {...drafts}>{children}</DraftsScope>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

/** What a dialog shows, the card's body: it takes the height the card has left, and scrolls inside it. */
export const DialogBody = OverlayBody

/** The dialog's foot, the card's: the caller's buttons, at its end. */
export const DialogFooter = OverlayFooter

/**
 * A dialog's form, its body and its foot (DialogFormFooter, form.tsx), laid in the card as
 * they are without one, so the body still scrolls between the head and the foot.
 */
export function DialogForm(props: DialogFormProps) {
  return <DialogFormRoot {...props} className="cromma-overlay-content" />
}

/**
 * A confirm, a dialog's card holding the question and what will happen, then Cancel and the
 * action in its foot, its only buttons: it has no close key. Cancel has the focus as it opens.
 * Escape answers it as Cancel does; a press outside never does. While busy the action spins and
 * nothing answers it.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const labels = useLabels()
  const { busy = false, title, description, confirmLabel, onConfirm, variant = 'primary' } = props
  const { root, outside, popup } = useOverlayParts(props)
  const cancel = useRef<HTMLButtonElement>(null)
  return (
    <AlertDialog.Root {...root}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="cromma-overlay-backdrop" />
        <AlertDialog.Viewport {...outside} className="cromma-overlay-viewport cromma-dialog-viewport">
          <AlertDialog.Popup {...popup} initialFocus={cancel} className="cromma-overlay-card cromma-dialog">
            <div className="cromma-overlay-header cromma-dialog-confirm-header">
              <AlertDialog.Title className="cromma-overlay-title">{title}</AlertDialog.Title>
              {description && (
                <AlertDialog.Description className="cromma-overlay-description">{description}</AlertDialog.Description>
              )}
            </div>
            <OverlayFooter>
              <AlertDialog.Close ref={cancel} disabled={busy} render={<Button />}>
                {labels.cancel}
              </AlertDialog.Close>
              <Button variant={variant} loading={busy} onClick={onConfirm}>
                {confirmLabel}
              </Button>
            </OverlayFooter>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}
