import { createContext, use, useCallback, useEffect, useState, useSyncExternalStore } from 'react'

import { shortcutHeard, typedAt } from './kbd'
import { innermostEscape, useFinalFocus } from './overlay'
import { keep } from './stored'

// What every style's sidebar does the same way, whatever it looks like: whether it is folded,
// and how wide it was made where the style lets it be, both kept for the next visit and held on
// the document's root, so a style's sheets draw it with no script of their own and a page that
// was left folded never paints open first; and the keys that fold it, where the style hears
// them. And where a sidebar's rows are drawn: in the column beside the page, or in the panel a
// narrow window opens over it, which a row pressed closes, and a choice in the account's menu,
// and which is there only while the window is narrow.

const FOLDED_KEY = 'ui.sidebar'
const WIDTH_KEY = 'ui.sidebar-width'

/**
 * Restores the sidebar as it was left before the page paints: `data-sidebar="collapsed"` on the
 * root while it is folded, and `--sidebar-width` on the root where it was made wider or
 * narrower. The app puts it in its document's `<head>`, as it does the colour scheme's.
 */
export const SIDEBAR_SCRIPT = `try{var r=document.documentElement,s=localStorage;if(s.getItem('${FOLDED_KEY}')==='collapsed')r.dataset.sidebar='collapsed';var w=Number(s.getItem('${WIDTH_KEY}'));if(w>0)r.style.setProperty('--sidebar-width',w+'px')}catch(e){}`

/** Calls `onChange` whenever this document's root records the sidebar folded, opened or resized. */
function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-sidebar', 'style'] })
  return () => observer.disconnect()
}

const folded = () => document.documentElement.dataset.sidebar === 'collapsed'

/** Whether the sidebar is folded; open while the page is drawn on a server. */
export const useSidebarCollapsed = () => useSyncExternalStore(subscribe, folded, () => false)

/**
 * Folds the sidebar or opens it, on the document's root, and keeps that for the next visit;
 * where storage is refused, the root holds it while the page is open.
 */
export function setSidebarCollapsed(collapsed: boolean) {
  const root = document.documentElement
  if (collapsed) root.dataset.sidebar = 'collapsed'
  else delete root.dataset.sidebar
  keep(FOLDED_KEY, collapsed ? 'collapsed' : null)
}

const width = () => {
  const given = Number.parseFloat(document.documentElement.style.getPropertyValue('--sidebar-width'))
  return Number.isFinite(given) ? given : null
}

/** The width in pixels the sidebar was made, or `null` while it has the style's own. */
export const useSidebarWidth = () => useSyncExternalStore(subscribe, width, () => null)

/**
 * Makes the sidebar `px` wide, or gives it back the style's own width (`null`): `--sidebar-width`
 * on the document's root, kept for the next visit, or held by the root alone where storage is
 * refused. A style whose sidebar is resized holds it within its own bounds; one whose sidebar is
 * not draws its own width whatever is set.
 */
export function setSidebarWidth(px: number | null) {
  const root = document.documentElement
  if (px === null) root.style.removeProperty('--sidebar-width')
  else root.style.setProperty('--sidebar-width', `${Math.round(px)}px`)
  keep(WIDTH_KEY, px === null ? null : String(Math.round(px)))
}

/** The keys that fold the sidebar and open it again, where a style's sidebar hears them (`useSidebarFoldKey`). */
export const SIDEBAR_FOLD_KEYS = ['mod', '['] as const

/**
 * Folds the sidebar or opens it on Mod+[, for a style's Sidebar that hears it, wherever the
 * focus is but in a field, while the sidebar is beside the page (the window is not `narrow`, the
 * style's media query), as a page's shortcut is heard (`shortcutHeard`). The key is the one in
 * that place on the keyboard, whatever it types, so a layout that types `[` with another key
 * held reaches it too. Two sidebars on a page (examples side by side) fold once between them:
 * the first to hear the key holds back its default, and the other leaves it.
 */
export function useSidebarFoldKey(narrow: string) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'BracketLeft' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.repeat || typedAt(event.target) || !shortcutHeard(event, false) || matchMedia(narrow).matches) return
      event.preventDefault()
      setSidebarCollapsed(!folded())
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [narrow])
}

/** Where a sidebar's rows are drawn: the column beside the page, or the panel over it, and how that panel is closed. */
export interface SidebarPlace {
  place: 'column' | 'panel'
  /** Closes the panel the rows are in; in the column it does nothing. */
  close: () => void
}

/** Where a sidebar's rows are drawn: the column unless a style's sidebar sets the panel round them. */
export const SIDEBAR_PLACE = createContext<SidebarPlace>({ place: 'column', close: () => {} })

/** Whether the window matches `query`; not where it cannot be asked, as on a server. */
function useMedia(query: string) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof matchMedia !== 'function') return () => {}
      const media = matchMedia(query)
      media.addEventListener('change', onChange)
      return () => media.removeEventListener('change', onChange)
    },
    [query],
  )
  return useSyncExternalStore(
    subscribe,
    () => typeof matchMedia === 'function' && matchMedia(query).matches,
    () => false,
  )
}

/**
 * The panel a narrow window opens the sidebar in, for a style's Sidebar, `narrow` being the
 * media query of the windows the style draws its bar on (`(width < 48rem)`): `root` for the
 * Root of the dialog it is drawn as, `popup` for its Popup (`useFinalFocus`), and `place`, the
 * SIDEBAR_PLACE it sets round what it draws there, whose `close` closes it. It is open only
 * while it was opened and the window is narrow: a window made wide closes it, as the column
 * beside the page takes its place, and made narrow again leaves it shut.
 */
export function useSidebarPanel(narrow: string) {
  const [opened, setOpened] = useState(false)
  const [place] = useState<SidebarPlace>(() => ({ place: 'panel', close: () => setOpened(false) }))
  const { ref, finalFocus } = useFinalFocus()
  const wide = !useMedia(narrow)
  if (opened && wide) setOpened(false)
  return {
    root: { open: opened, onOpenChange: innermostEscape((open: boolean) => setOpened(open)) },
    popup: { ref, finalFocus },
    place,
  }
}

/**
 * What a sidebar's row does once pressed, after its caller's own `onClick`: in the panel, it
 * closes it, unless that `onClick` kept the press from doing what it does (`preventDefault`).
 * A router's link keeps the browser from following it, to go there itself: that is no reason
 * to stay open, whichever runs first.
 */
export function useSidebarPress<Event extends React.MouseEvent>(onClick: ((event: Event) => void) | undefined) {
  const { close } = use(SIDEBAR_PLACE)
  return (event: Event) => {
    const prevented = event.defaultPrevented
    onClick?.(event)
    if (prevented || !event.defaultPrevented) close()
  }
}

/**
 * Where the rows calling it are drawn. A row the sidebar's caller adds of its own (a search
 * that opens a palette) closes the panel with it before it does what it does.
 */
export const useSidebarPlace = () => use(SIDEBAR_PLACE)

/**
 * What a SidebarAccount gives its menu as `onOpenChange`: a choice made in the menu closes the
 * panel the account is in, as a row pressed there does.
 */
export function useSidebarMenuChange() {
  const { close } = use(SIDEBAR_PLACE)
  return (open: boolean, details: { reason: string }) => {
    if (!open && details.reason === 'item-press') close()
  }
}
