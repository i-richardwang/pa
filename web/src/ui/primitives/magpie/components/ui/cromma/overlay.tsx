import { Drawer as BaseDrawer } from '@base-ui/react/drawer'
import { clsx } from 'clsx'

import type { OverlayBodyProps, OverlayFooterProps, OverlayHeaderParts, OverlayProps } from '../contract/overlay'
import { useDismissibleParts } from '../contract/overlay'
import { OUTLINE_START, SectionOutline } from '../contract/section'
import { CloseButton } from './close-button'
import { ScrollArea } from './scroll-area'

// What a Dialog, a Sheet and a Drawer hold alike, drawn by styles/cromma/parts/overlay.css as
// CrommaCode's dialogs are: a card with its title and close key on one line, the body that scrolls,
// and the foot under a hairline; and the card a Sheet and a Drawer are, on an edge of the screen.

/**
 * The close key at the end of the title's line, which does nothing while the card is busy, then
 * the title and the line under it. The key comes first, so Tab reaches it first.
 */
export function OverlayHeader(props: {
  parts: OverlayHeaderParts
  title: React.ReactNode
  description?: React.ReactNode | undefined
  busy: boolean
}) {
  const { parts, title, description, busy } = props
  return (
    <>
      <div className="cromma-overlay-close">
        <parts.Close disabled={busy} render={<CloseButton />} />
      </div>
      <div className="cromma-overlay-header">
        <parts.Title className="cromma-overlay-title">{title}</parts.Title>
        {description && <parts.Description className="cromma-overlay-description">{description}</parts.Description>}
      </div>
    </>
  )
}

/**
 * What a card shows: cromma's ScrollArea, which takes the height the card has left and scrolls
 * inside it, reached by the keyboard while it does. The titles of the Sections in it start the
 * outline again, beside the card's own.
 */
export function OverlayBody({ children }: OverlayBodyProps) {
  return (
    <ScrollArea className="cromma-overlay-body">
      <div className="cromma-overlay-body-content">
        <SectionOutline value={OUTLINE_START}>{children}</SectionOutline>
      </div>
    </ScrollArea>
  )
}

/** A card's foot, under its hairline: the caller's buttons, at its end. */
export function OverlayFooter({ children }: OverlayFooterProps) {
  return <div className="cromma-overlay-footer">{children}</div>
}

/**
 * A modal card on an edge of the screen, a Sheet's and a Drawer's, over the scrim, its class
 * (`className`) saying where it stands and how it moves. Escape, the close key, a press outside
 * and a swipe towards its edge each ask to close, unless it is busy, when a swipe lets the card
 * spring back; a press outside does not under `disablePointerDismissal`. The header stays outside
 * Base UI's Content, so a drag that starts on it moves the card, while text in the body can still
 * be selected.
 */
export function EdgePanel(props: OverlayProps & { edge: 'left' | 'right' | 'down'; className: string }) {
  const { title, description, busy = false, edge, className, children } = props
  const { root, outside, popup } = useDismissibleParts(props)
  return (
    <BaseDrawer.Root {...root} swipeDirection={edge}>
      <BaseDrawer.Portal>
        <BaseDrawer.Backdrop className="cromma-overlay-backdrop" />
        <BaseDrawer.Viewport {...outside} className="cromma-overlay-viewport">
          <BaseDrawer.Popup {...popup} className={clsx('cromma-overlay-card cromma-overlay-edge', className)}>
            <OverlayHeader parts={BaseDrawer} title={title} description={description} busy={busy} />
            <BaseDrawer.Content className="cromma-overlay-content">{children}</BaseDrawer.Content>
          </BaseDrawer.Popup>
        </BaseDrawer.Viewport>
      </BaseDrawer.Portal>
    </BaseDrawer.Root>
  )
}
