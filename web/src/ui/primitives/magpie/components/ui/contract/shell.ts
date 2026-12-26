import type { useRender } from '@base-ui/react/use-render'
import { useId, useRef } from 'react'

// The frame an app's pages are shown in, in every style: the sidebar its places are listed in,
// beside the page in view. An app writes it once, round its routes (`AppShell` with a `Sidebar`
// of `NavLink`s), and a `Page` in it for each route. Nothing in it needs a router: each place is
// an `<a>`, or the router's link in its place (`render`), as a ButtonLink is, and the one a
// viewer is on says so as a router's link says it, `aria-current="page"`, which the style draws.
//
// The sidebar folds away and opens again from its own button. How far it folds is the style's
// (to its icons, or out of sight), and so is whether it can be made wider; what it was left at
// is kept for the next visit and restored before the page paints (sidebar.ts). Where the window
// is too narrow for it beside the page, the style draws a bar over the page instead, with the
// logo and a button that opens the same sidebar as a panel over the page: one list of places
// for every width, so the app writes it once. A place pressed in the panel closes it, and
// so does a choice in the account's menu.

/**
 * The frame: the sidebar beside the page, or the bar over it on a narrow window, and the
 * page as the document's `main` landmark. The first thing Tab reaches is a link that skips to
 * it (`Labels.skipToContent`), shown only while it has the focus.
 */
export interface AppShellProps {
  /** The Sidebar. */
  sidebar: React.ReactElement
  /** The page in view: a Page. */
  children: React.ReactNode
  /** How much room it takes where that is not the whole window (a frame among examples); never how it looks. */
  className?: string | undefined
}

/**
 * What a style's AppShell gives the link that skips to the page, and the page's `main`. The
 * link moves the focus to the page rather than to its address, which is the router's: a router
 * that keeps the page in the address's fragment is not sent elsewhere.
 */
export function useSkipLink() {
  const id = useId()
  const ref = useRef<HTMLElement>(null)
  return {
    link: {
      href: `#${id}`,
      onClick: (event: React.MouseEvent) => {
        event.preventDefault()
        ref.current?.focus()
      },
    },
    main: { id, tabIndex: -1, ref },
  }
}

/**
 * The places of an app, its navigation landmark (`Labels.navigation`): its logo, a search over
 * everything where it has one, the places, the rows kept apart from them at its foot, and who
 * is signed in. Its button folds it (`Labels.collapseSidebar`) and opens it again
 * (`Labels.expandSidebar`), and says whether it is open. Where the style draws the account is
 * the style's: at the foot, or heading the sidebar in the logo's place where one is given.
 */
export interface SidebarProps {
  /** The app's logo, usually a link to its home; drawn by the app, at the height of a row. */
  logo: React.ReactNode
  /** A SidebarSearch, where the app has a search over everything. */
  search?: React.ReactNode | undefined
  /** Rows kept apart from the places, at its foot: NavLinks and NavButtons (settings, help, signing out). */
  foot?: React.ReactNode | undefined
  /** Who is signed in: a SidebarAccount. */
  account?: React.ReactNode | undefined
  /** The places: NavLinks, and NavButtons for what acts rather than goes somewhere. */
  children: React.ReactNode
}

/** What a sidebar's row shows: an icon, and its words. */
interface NavRow {
  /** The place's icon, which the row sizes. */
  icon: React.ReactNode
  /**
   * What it is called, shown on the row, and its name to a screen reader still where the
   * sidebar is folded to its icons.
   */
  children: string
}

/**
 * A place in the sidebar: an `<a>` (`href`), or the router's link in its place (`render`), so
 * going from page to page stays the router's. It says it is the page one is on with
 * `aria-current="page"`, which a router's link sets itself, and `current` sets on a plain `<a>`.
 */
export interface NavLinkProps extends Omit<useRender.ComponentProps<'a'>, 'className' | 'style' | 'children'>, NavRow {
  /** It is the page one is on, for a plain `<a>`; a router's link given as `render` says so itself. */
  current?: boolean | undefined
}

/**
 * A row of the sidebar that acts rather than goes somewhere (a new draft, signing out, a
 * form's submit): a NavLink's row, a `<button>`, never current. It does not submit the form it
 * is in unless told to (`type="submit"`).
 */
export interface NavButtonProps
  extends Omit<React.ComponentProps<'button'>, 'className' | 'style' | 'children'>,
    NavRow {}

/** The keys that open the search from anywhere, as a Kbd takes them: Cmd+K or Ctrl+K. */
export const SEARCH_KEYS = ['mod', 'K'] as const

/**
 * The way into an app's search over everything (a command palette the app opens): a button
 * in the sidebar that names the keys that open it from anywhere (`SEARCH_KEYS`) to assistive
 * technology (`aria-keyshortcuts`, `keyShortcuts`); whether it shows them too is the style's.
 * Listening for those keys is the app's.
 */
export interface SidebarSearchProps extends Omit<React.ComponentProps<'button'>, 'className' | 'style' | 'children'> {
  /** What it is called: its words, and its name to a screen reader. */
  label: string
}

/**
 * Who is signed in: their avatar and name, and a line on the account where there is one, on a
 * button that opens their menu (settings, signing out). Its name to a screen reader is what it
 * shows.
 */
export interface SidebarAccountProps {
  /** Their name, from which their Avatar is drawn. */
  name: string
  /** Drawn in the Avatar's place: their picture, the mark of their workspace. */
  avatar?: React.ReactNode | undefined
  /** A line on the account under the name: a plan, a workspace, an address. */
  detail?: string | undefined
  /** What their menu holds: MenuLinks, MenuItems, MenuSeparators. */
  children: React.ReactNode
}

declare module './components' {
  interface Contract {
    AppShell: AppShellProps
    NavButton: NavButtonProps
    NavLink: NavLinkProps
    Sidebar: SidebarProps
    SidebarAccount: SidebarAccountProps
    SidebarSearch: SidebarSearchProps
  }
}
