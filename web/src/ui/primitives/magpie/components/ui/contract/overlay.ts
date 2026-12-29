import { useState } from 'react'

// What a dialog, a confirm, a sheet and a drawer share in every style: each is a Base UI popup
// over the page that holds the keyboard's focus while it is open, and each is controlled: it is
// open while the app says so, only asks to close, and asks nothing while work it started is
// under way. The props here are theirs alike, and `useOverlayParts` and `useDismissibleParts`
// turn them into what Base UI's parts take, so every style refuses a close, reports one and keeps
// the focus through a press outside the same way. The command palette is controlled as they are,
// with no work of its own to wait on.
//
// And what every popup does alike, a menu's and a popover's too (`usePopupParts`): Escape
// belongs to the innermost thing that acts on it, so one a field inside has taken (a search it
// emptied) leaves the popup open; and as a popup closes, the focus always has somewhere to go.

/** Whether it is open, and what it says when it asks to close. */
export interface OverlayControl {
  /** Whether it is open. It is the app's to hold: it never closes itself. */
  open: boolean
  /** Asks to open or close: once for each Escape, close button, press outside or swipe away that would close it. */
  onOpenChange: (open: boolean) => void
  /** Called once it has gone from the page, its closing movement done: the time to unmount it or drop what it showed. */
  onClosed?: (() => void) | undefined
  /**
   * Work it started is under way: nothing that closes it asks to, a swipe included, until the
   * app says the work is done; a panel swiped away springs back.
   */
  busy?: boolean | undefined
}

/** What a dialog, a sheet and a drawer take alike: a panel with a title over what the caller puts in it. */
export interface OverlayProps extends OverlayControl {
  /** What it is called: its heading, and the name a screen reader gives it. */
  title: React.ReactNode
  /** A line under the title on what it is for, read out with its name. */
  description?: React.ReactNode | undefined
  /**
   * A press outside does not ask to close, so drafts typed into it are not lost to a stray
   * press; Escape, the close button and a swipe, where it has one, still do. Each style may
   * show that the press was refused.
   */
  disablePointerDismissal?: boolean | undefined
  /** What it holds, under the title: its body, and its footer where it has actions. */
  children: React.ReactNode
}

/**
 * What it shows, under its title, which scrolls when it outgrows the room it has. While there
 * is more to scroll to, the keyboard reaches it, with the focus ring, so the arrow keys scroll
 * it; while there is not, Tab passes it by.
 */
export interface OverlayBodyProps {
  children: React.ReactNode
}

/**
 * Its foot, kept in view under its body while that scrolls: the caller's own Buttons, at most
 * one of them `primary`. A form in the body is submitted from here by a Button's
 * `type="submit"` and `form`, naming the form's `id`.
 */
export interface OverlayFooterProps {
  children: React.ReactNode
}

/**
 * The parts of the Base UI component a dialog, a sheet or a drawer is drawn on (Dialog's, or
 * Drawer's) that a style's header draws them with: the title, the line under it, and the close
 * button.
 */
export interface OverlayHeaderParts {
  Title: React.ComponentType<{ className?: string | undefined; children?: React.ReactNode | undefined }>
  Description: React.ComponentType<{ className?: string | undefined; children?: React.ReactNode | undefined }>
  Close: React.ComponentType<{
    disabled?: boolean | undefined
    'aria-label'?: string | undefined
    className?: string | undefined
    render?: React.ReactElement | undefined
    children?: React.ReactNode | undefined
  }>
}

/**
 * Keeps the focus inside when a press outside lands on the layer round the panel: the browser
 * would move it to the page under the press, and Base UI, which keeps the focus inside while
 * the keyboard moves it, does not take it back from a press it refuses. A press that started
 * inside the panel and bubbled up is left alone.
 */
function keepFocus(event: React.MouseEvent) {
  if (event.target === event.currentTarget) event.preventDefault()
}

/** What Base UI tells a popup's `onOpenChange` besides whether it is open: why, the event that asked, and the way to refuse it. */
interface OpenChangeDetails {
  reason: string
  event: Event
  cancel: () => void
}

/**
 * Whether a key was pressed on a control that is disabled yet kept in reach of the keyboard,
 * which holds back the default of every key but Tab and acts on none (Base UI's
 * `focusableWhenDisabled`).
 */
const onDisabledControl = (event: Event) =>
  event.target instanceof Element && event.target.matches('[aria-disabled="true"]')

/**
 * A popup's Root `onOpenChange`, round the one its caller gives: an Escape that something inside
 * has already acted on, holding back its default (a search it emptied), is not the popup's, so
 * the dismissal it asks for is refused and the next Escape closes it; anything else is passed
 * on, an Escape held back by a disabled control too, which acted on nothing. Base UI hears
 * Escape on the document, after what is inside has.
 */
export function innermostEscape<Details extends OpenChangeDetails>(
  onOpenChange?: ((open: boolean, details: Details) => void) | undefined,
) {
  return (open: boolean, details: Details) => {
    const taken = details.reason === 'escape-key' && details.event.defaultPrevented && !onDisabledControl(details.event)
    if (!open && taken) details.cancel()
    else onOpenChange?.(open, details)
  }
}

/** What Tab may reach, to find a control's neighbours by: each is kept only where its `tabIndex` lets Tab reach it. */
const TABBABLE = 'a[href], area[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable]'

/**
 * Each popup drawn, by its Popup, with where the focus may go as it closes, in order: what had
 * the focus as it opened, the controls round that, and, where that was in another popup (a
 * confirm asked from a menu's row), where the focus may go as that one closes.
 */
const trails = new WeakMap<Element, HTMLElement[]>()

/** The popup `element` is in, if it is in one: its Popup, as `trails` holds it. */
function popupOf(element: Element) {
  for (let at: Element | null = element; at; at = at.parentElement) if (trails.has(at)) return at
  return null
}

/**
 * Whether `element` is on the page and drawn. A browser that cannot tell whether it is drawn (an
 * older Safari, a test's document) takes it as drawn.
 */
const shown = (element: HTMLElement) => element.isConnected && element.checkVisibility?.() !== false

/**
 * Where the focus may go as `popup` closes, opened while `had` had the focus: `had`, then the
 * controls round it where it is (the page, or the popup it is in), those the next Tab would reach
 * first and then those before it, nearest first, and then that popup's own.
 */
function trailFrom(had: Element | null, popup: HTMLElement): HTMLElement[] {
  if (!(had instanceof HTMLElement) || had === had.ownerDocument.body) return []
  const layer = popupOf(had)
  const reachable = [...had.ownerDocument.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (each) =>
      each.tabIndex >= 0 &&
      !each.hasAttribute('data-base-ui-focus-guard') &&
      !had.contains(each) &&
      !popup.contains(each) &&
      popupOf(each) === layer,
  )
  const after = reachable.filter((each) => had.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING)
  const before = reachable.filter((each) => had.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_PRECEDING)
  return [had, ...after, ...before.reverse(), ...((layer && trails.get(layer)) ?? [])]
}

/**
 * What a popup's Popup part takes so that, as it closes, the focus has somewhere to go: `ref`,
 * which notes as it opens where the focus may go (`trailFrom`), and `finalFocus`. The focus goes
 * back to what had it as the popup opened, unless it has moved on outside the popup meanwhile,
 * where it stays. Where that has gone from the page by then (the row a menu's Delete removed
 * with its trigger, the menu a confirm was asked from) or is hidden by then (a bar a wider
 * window hides), it goes to the nearest control still there: one the next Tab would have reached
 * from it, or else one before, and past the popup it was in, as that popup's would. Where Base
 * UI gives nothing back on purpose (a press outside, on a browser that would scroll to it),
 * nothing is. `panel` is the popup itself, for one that takes the focus as it opens.
 */
export function useFinalFocus() {
  const [focus] = useState(() => {
    const panel: { current: HTMLElement | null } = { current: null }
    let trail: HTMLElement[] = []
    return {
      panel,
      ref: (element: HTMLElement | null) => {
        if (!element) return
        panel.current = element
        trail = trailFrom(element.ownerDocument.activeElement, element)
        trails.set(element, trail)
      },
      finalFocus: (closeType: string) => {
        const element = panel.current
        if (!element) return true
        const doc = element.ownerDocument
        const active = doc.activeElement
        if (active && active !== doc.body && !element.contains(active)) return false
        const back = trail.find(shown)
        if (!back) return true
        // What is given back may leave the page in the change that closes the popup (a row
        // holding a menu's trigger, deleted by the menu): then the next still there is focused.
        setTimeout(() => {
          if ((doc.activeElement !== doc.body && doc.activeElement !== null) || shown(back)) return
          for (const each of trail.slice(trail.indexOf(back) + 1)) {
            if (!shown(each)) continue
            each.focus({ preventScroll: true, focusVisible: closeType === 'keyboard' })
            if (doc.activeElement === each) return
          }
        })
        return back
      },
    }
  })
  return focus
}

/**
 * What a style gives Base UI's parts for a popup opened from its trigger, a Menu, a Popover or a
 * ContextMenu: `root` for the Root, the caller's `onOpenChange` heard as `innermostEscape` has
 * it, and `popup` for the Popup, as `useFinalFocus` gives it.
 */
export function usePopupParts<Details extends OpenChangeDetails>(
  onOpenChange?: ((open: boolean, details: Details) => void) | undefined,
) {
  const { ref, finalFocus } = useFinalFocus()
  return { root: { onOpenChange: innermostEscape(onOpenChange) }, popup: { ref, finalFocus } }
}

/**
 * What a style gives Base UI's parts for a confirm (AlertDialog) and the command palette, and
 * the base of `useDismissibleParts`: `root` for the Root, `outside` for the layer a press
 * outside lands on (the viewport the panel is laid in, or the backdrop where there is none), and
 * `popup` for the Popup (`useFinalFocus`), with `panel`, the Popup as it is drawn. A change asked
 * while it is busy is cancelled, so Base UI keeps it open as it was, and a panel swiped away
 * springs back; so is an Escape something inside has taken (`innermostEscape`); any other is
 * passed to the app. Once it has closed and its movement has ended, the app hears `onClosed`.
 */
export function useOverlayParts({ open, onOpenChange, onClosed, busy = false }: OverlayControl) {
  const { ref, finalFocus, panel } = useFinalFocus()
  return {
    root: {
      open,
      onOpenChange: innermostEscape((next: boolean, details: OpenChangeDetails) => {
        if (busy) details.cancel()
        else onOpenChange(next)
      }),
      onOpenChangeComplete: (next: boolean) => {
        if (!next) onClosed?.()
      },
    },
    outside: { onMouseDown: keepFocus },
    // A reopened popup can reuse the same node mid-exit. Reattach the ref to record
    // this opening’s trigger, keeping the previous trail until focus has returned.
    popup: { ref: open ? ref : undefined, finalFocus, inert: !open },
    panel,
  }
}

/**
 * What a style gives Base UI's parts for a sheet or a drawer (a Dialog's, through
 * `useDialogParts`): `useOverlayParts`', with the Root told to refuse a press outside while it
 * is busy as well as where the caller asks.
 * A style reads `root.disablePointerDismissal` to show where a press outside would close it.
 */
export function useDismissibleParts(props: OverlayControl & Pick<OverlayProps, 'disablePointerDismissal'>) {
  const { busy = false, disablePointerDismissal = false } = props
  const { root, ...parts } = useOverlayParts(props)
  return { root: { ...root, disablePointerDismissal: busy || disablePointerDismissal }, ...parts }
}
