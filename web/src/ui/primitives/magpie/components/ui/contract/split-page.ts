import { useSyncExternalStore } from 'react'

import { keep, kept } from './stored'

// A page in two panels, in every style: the main one, which holds what the page is for (a grid of
// cards), and a side one beside it, which holds what is looked at alongside (a PaneList). Each is
// named by its own heading, the main one's the page's `h1` and the side one's an `h2`, with the
// controls acting on what it holds beside it, and each is a region named by that heading that
// scrolls by itself, under a name of its own as a Page's content does (useScrollName). What the
// main panel holds is set in the style's gutter, as a Page's content is; what the side one holds
// runs to its edges and keeps its own inset (a PaneList's entries). Where the page is too narrow
// for both side by side, the side one comes after the main one. How the panels are drawn and
// parted, and whether the side one can be made wider, are the style's.
//
// Where a style lets the side panel be made wider or narrower, the width it was made is kept
// for the next visit, as the sidebar's is (sidebar.ts), and held while the page is open: read
// once, and changed only where it is made, in this tab or, unlike the sidebar's, in another. A
// SplitPage is drawn by script alone, so it reads the width kept as it is first drawn, and needs
// nothing in the document's head.

/** One panel of a SplitPage. */
export interface SplitPane {
  /** What the panel holds: its heading, and the name of its region. */
  title: string
  /** Controls acting on what the panel holds (a range, a refresh), at its header's end. */
  actions?: React.ReactNode | undefined
  /** What it holds: CardGrid, PaneList, PanelEmpty. */
  children: React.ReactNode
}

export interface SplitPageProps {
  /** What the page is for; its title is the page's `h1`. */
  main: SplitPane
  /** What is looked at beside it; its title is an `h2`. */
  side: SplitPane
}

/** What a SplitPage's panel says in place of what it holds while it has nothing: one line, in the panel's own size. */
export interface PanelEmptyProps {
  children: React.ReactNode
}

const WIDTH_KEY = 'ui.side-panel-width'

/** The width storage keeps, or `null` where it keeps none. */
function stored() {
  const given = Number(kept(WIDTH_KEY))
  return given > 0 ? given : null
}

/**
 * The width this page holds while a SplitPage draws it: storage's, read as the first one starts
 * listening, then changed by `setSidePanelWidth` here and by another tab of the app keeping
 * another. Where storage refuses to keep one, the width made on this visit is held all the same.
 */
let held: number | null = null
/** The width made on this visit where storage refused to keep it; `undefined` while storage holds it. */
let refused: number | null | undefined

const listeners = new Set<() => void>()
const notify = () => {
  for (const listener of listeners) listener()
}

/** The width this visit has where nothing draws it: the one made here where storage refused it, else storage's. */
const visit = () => (refused === undefined ? stored() : refused)

/** Another tab kept another width, or forgot it (`key` null where all of storage was cleared). */
function onStorage(event: StorageEvent) {
  if (event.key !== WIDTH_KEY && event.key !== null) return
  held = stored()
  notify()
}

/** Calls `onChange` whenever the width held changes, here or in another tab. */
function subscribe(onChange: () => void) {
  if (listeners.size === 0) {
    held = visit()
    window.addEventListener('storage', onStorage)
  }
  listeners.add(onChange)
  return () => {
    listeners.delete(onChange)
    if (listeners.size === 0) window.removeEventListener('storage', onStorage)
  }
}

/** The width held, or, before anything draws it, the one it will hold. */
const width = () => (listeners.size > 0 ? held : visit())

/** The width in pixels the side panel was made, or `null` while it has the style's own. */
export const useSidePanelWidth = () => useSyncExternalStore(subscribe, width, () => null)

/**
 * Makes every SplitPage's side panel `px` wide, or gives it back the style's own width (`null`),
 * kept for the next visit, or for this one alone where storage is refused. A style whose side
 * panel is resized holds it within its own bounds; one whose panel is not draws its own width.
 */
export function setSidePanelWidth(px: number | null) {
  const value = px === null ? null : Math.round(px)
  refused = keep(WIDTH_KEY, value === null ? null : String(value)) ? undefined : value
  held = value
  notify()
}

declare module './components' {
  interface Contract {
    PanelEmpty: PanelEmptyProps
    SplitPage: SplitPageProps
  }
}
