import { Drawer as BaseDrawer } from '@base-ui/react/drawer'
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { clsx } from 'clsx'
import { Menu as MenuGlyph } from 'lucide-react'
import { useId, useSyncExternalStore } from 'react'

import { currentPageProps } from '../contract/current'
import { keyShortcuts } from '../contract/kbd'
import { useLabels } from '../contract/labels'
import type { PanelBounds } from '../contract/resize-edge'
import type {
  AppShellProps,
  NavButtonProps,
  NavLinkProps,
  SidebarAccountProps,
  SidebarProps,
  SidebarSearchProps,
} from '../contract/shell'
import { SEARCH_KEYS, useSkipLink } from '../contract/shell'
import {
  SIDEBAR_FOLD_KEYS,
  SIDEBAR_PLACE,
  setSidebarCollapsed,
  setSidebarWidth,
  useSidebarCollapsed,
  useSidebarMenuChange,
  useSidebarPanel,
  useSidebarPlace,
  useSidebarPress,
  useSidebarWidth,
} from '../contract/sidebar'
import { TruncateRoot } from '../contract/truncate'
import { Avatar } from './avatar'
import { ChevronDownGlyph, CrossGlyph, Glyph, SearchGlyph } from './glyphs'
import { IconButton } from './icon-button'
import { Kbd } from './kbd'
import { Menu, MenuGroup } from './menu'
import { PANE } from './pane'
import { ResizeEdge } from './resize-edge'
import { ScrollArea } from './scroll-area'
import { TOOLTIP_DELAYS, TooltipCard } from './tooltip'
import { Truncate } from './truncate'

// The frame of an app, drawn by styles/cromma/components/shell.css as CrommaCode's window: panes on a
// canvas, 6px apart and 6px in from its sides. The sidebar's is headed by the logo and the key
// that folds it; under them the search stands where New Session does, then the places, rows as
// the settings' own, and who is signed in at its foot. Folded, its pane goes and what is left is
// the window's icon rail, circles on the canvas. It is made wider or narrower by the gap beside
// it, and folds and opens from the keyboard with Mod+[. Where the window is too narrow for it
// beside the page, a strip over the page opens the same pane from the window's start.

/** How wide the sidebar may be made, and how wide it is until it is made otherwise. */
const WIDTH: PanelBounds = { min: 220, max: 520, initial: 264 }

// Canvas before navigation, between panes and after the workspace.
const FRAME = 3 * 6
const DEFAULT_WORKSPACE = 768 - WIDTH.min - FRAME
export const sidebarNarrow = (workspaceMin = DEFAULT_WORKSPACE) =>
  `(width < ${workspaceMin + FRAME + WIDTH.min}px)`

// The same media query governs the first server-rendered frame, the drawer and the fold keys.
const NARROW_LAYOUT = `
  .cromma-shell { flex-direction: column; padding: 0; }
  .cromma-shell-sidebar { display: none; }
  .cromma-shell-strip { display: flex; }
  .cromma-shell-strip + .cromma-shell-main { padding: 0 6px 6px; }
`

function subscribeWidth(change: () => void) {
  window.addEventListener('resize', change)
  return () => window.removeEventListener('resize', change)
}

/** The frame: the sidebar beside the page on the canvas, or the strip over it on a narrow window. */
export function AppShell(props: AppShellProps) {
  const { sidebar, children, className } = props
  const labels = useLabels()
  const skip = useSkipLink()
  return (
    <div className={clsx('cromma-shell', className)}>
      <a {...skip.link} className="cromma-shell-skip">
        {labels.skipToContent}
      </a>
      {sidebar}
      <main {...skip.main} className="cromma-shell-main">
        {children}
      </main>
    </div>
  )
}

/** CrommaCode's sign for the sidebar: a wide rounded window, and in it the sidebar's edge. */
const SidebarGlyph = () => (
  <Glyph d="M6.5 4h11a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5h-11a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5m2 3.5v9" />
)

/**
 * The key at the head's end that folds the sidebar to its rail; folded, it is the rail's first
 * key, which opens it again. It is one button either way, so the focus stays on it.
 */
function FoldButton() {
  const labels = useLabels()
  const folded = useSidebarCollapsed()
  return (
    <IconButton
      label={folded ? labels.expandSidebar : labels.collapseSidebar}
      icon={<SidebarGlyph />}
      size="lg"
      side={folded ? 'right' : 'bottom'}
      keys={SIDEBAR_FOLD_KEYS}
      aria-expanded={!folded}
      onClick={() => setSidebarCollapsed(!folded)}
    />
  )
}

/** The gap the sidebar is made wider or narrower by, beside it. */
function SidebarEdge({ nav, reserved }: { nav: string; reserved: number }) {
  const labels = useLabels()
  const made = useSidebarWidth()
  const max = useSyncExternalStore(
    subscribeWidth,
    () => Math.min(WIDTH.max, window.innerWidth - reserved),
    () => WIDTH.max,
  )
  if (max <= WIDTH.min) return null
  return (
    <ResizeEdge
      label={labels.resizePanel(labels.navigation)}
      controls={nav}
      made={made}
      bounds={{ ...WIDTH, max }}
      grows="end"
      onResize={setSidebarWidth}
      className="cromma-shell-sidebar-edge"
    />
  )
}

/**
 * What the sidebar holds, beside the page and in the panel alike: the logo and the key at its end
 * (folding the one, closing the other), the search, the places, scrolling, with the foot's rows
 * kept to the bottom, and who is signed in.
 */
function SidebarContent(props: SidebarProps & { tool: React.ReactNode }) {
  const { logo, search, foot, account, children, tool } = props
  return (
    <>
      <div className="cromma-shell-head">
        <span className="cromma-shell-logo">{logo}</span>
        {tool}
      </div>
      {search && <div className="cromma-shell-search-slot">{search}</div>}
      <ScrollArea fade className="cromma-shell-body">
        <div className="cromma-shell-rows">
          {children}
          {foot && <div className="cromma-shell-foot">{foot}</div>}
        </div>
      </ScrollArea>
      {account && <div className="cromma-shell-account-slot">{account}</div>}
    </>
  )
}

/**
 * The sidebar: the pane beside the page, folding to the rail, and, on a narrow window, the strip
 * over the page and the panel it opens. Both are always drawn and the stylesheet shows the one
 * the window has room for. The rows beside the page close nothing; the panel's close it as they
 * are pressed.
 */
export function Sidebar({ workspaceMin = DEFAULT_WORKSPACE, ...props }: SidebarProps & { workspaceMin?: number }) {
  const narrow = sidebarNarrow(workspaceMin)
  const reserved = FRAME + workspaceMin
  const labels = useLabels()
  const folded = useSidebarCollapsed()
  const navId = useId()
  const { root, popup, place } = useSidebarPanel(narrow)

  return (
    <>
      <style media={narrow}>{NARROW_LAYOUT}</style>
      <div className="cromma-shell-sidebar" style={{ '--cromma-shell-reserved': `${reserved}px` } as React.CSSProperties}>
        <nav id={navId} aria-label={labels.navigation} className={clsx(PANE, 'cromma-shell-column')}>
          <SidebarContent {...props} tool={<FoldButton />} />
        </nav>
        {!folded && <SidebarEdge nav={navId} reserved={reserved} />}
      </div>
      <BaseDrawer.Root {...root} swipeDirection="left">
        <header className="cromma-shell-strip">
          <BaseDrawer.Trigger
            render={<IconButton label={labels.menu} icon={<MenuGlyph />} size="lg" side="bottom" />}
          />
          <span className="cromma-shell-strip-logo">{props.logo}</span>
        </header>
        <BaseDrawer.Portal>
          <BaseDrawer.Backdrop className="cromma-overlay-backdrop" />
          <BaseDrawer.Viewport className="cromma-overlay-viewport">
            <BaseDrawer.Popup {...popup} className={clsx('cromma-overlay-edge', PANE, 'cromma-shell-panel')}>
              <BaseDrawer.Title className="sr-only">{labels.navigation}</BaseDrawer.Title>
              <SIDEBAR_PLACE value={place}>
                <SidebarContent
                  {...props}
                  tool={
                    <BaseDrawer.Close
                      render={<IconButton label={labels.close} icon={<CrossGlyph />} size="lg" side="bottom" />}
                    />
                  }
                />
              </SIDEBAR_PLACE>
            </BaseDrawer.Popup>
          </BaseDrawer.Viewport>
        </BaseDrawer.Portal>
      </BaseDrawer.Root>
    </>
  )
}

/**
 * What a row of the sidebar shows its words whole from: while they are cut where the pane ends,
 * over them, as every cut words are shown; on the rail, where its words are out of sight, beside
 * its circle. What opens a menu from the row (the account's) hands its props on through it.
 */
function RowTrigger({ children, ...opener }: { children: React.ReactElement } & React.HTMLAttributes<HTMLElement>) {
  const { place } = useSidebarPlace()
  const folded = useSidebarCollapsed() && place === 'column'
  return (
    <TruncateRoot
      {...TOOLTIP_DELAYS}
      {...opener}
      card={(words, anchor) => (
        <TooltipCard side={folded ? 'right' : 'top'} anchor={folded ? undefined : anchor}>
          {words.join(' ')}
        </TooltipCard>
      )}
    >
      {children}
    </TruncateRoot>
  )
}

/** A row's 16px icon, and its words, cut short where the pane ends and shown whole from the row. */
function RowContent({ icon, children }: { icon: React.ReactNode; children: string }) {
  return (
    <>
      <span aria-hidden="true" className="cromma-shell-icon">
        {icon}
      </span>
      <span className="cromma-shell-label">
        <Truncate>{children}</Truncate>
      </span>
    </>
  )
}

/**
 * A place in the sidebar, as a page of CrommaCode's settings: a 32px pill, its icon in the secondary
 * ink before its words, lit under the pointer, and on the selected fill where one is. On the
 * rail, a circle of 36px round its icon.
 */
export function NavLink(props: NavLinkProps) {
  const { icon, children, current, render, onClick, ...rest } = props
  const press = useSidebarPress(onClick)
  const place = useRender({
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>(
      {
        className: 'cromma-shell-row',
        children: <RowContent icon={icon}>{children}</RowContent>,
      },
      currentPageProps(current),
      rest,
      { onClick: press },
    ),
  })
  return <RowTrigger>{place}</RowTrigger>
}

/** A row that acts rather than goes somewhere: a NavLink's row, as a button. */
export function NavButton(props: NavButtonProps) {
  const { icon, children, onClick, type = 'button', ...rest } = props
  const press = useSidebarPress(onClick)
  return (
    <RowTrigger>
      <button {...rest} type={type} onClick={press} className="cromma-shell-row">
        <RowContent icon={icon}>{children}</RowContent>
      </button>
    </RowTrigger>
  )
}

/**
 * The way into the app's search, a field as far across and as tall as CrommaCode's New Session: the
 * glass and what it searches in the secondary ink, and at its end the keys that open it from
 * anywhere. On the rail, a circle round the glass.
 */
export function SidebarSearch(props: SidebarSearchProps) {
  const { label, onClick, type = 'button', ...rest } = props
  const press = useSidebarPress(onClick)
  return (
    <RowTrigger>
      <button
        {...rest}
        type={type}
        aria-keyshortcuts={keyShortcuts(SEARCH_KEYS)}
        onClick={press}
        className="cromma-shell-row cromma-shell-search"
      >
        <RowContent icon={<SearchGlyph />}>{label}</RowContent>
        <span aria-hidden="true" className="cromma-shell-search-keys">
          <Kbd keys={SEARCH_KEYS} />
        </span>
      </button>
    </RowTrigger>
  )
}

/**
 * Who is signed in, a row at the sidebar's foot: their avatar in an icon's place, their name over
 * the line on the account, and a chevron. Its menu opens over it, headed by their name. On the
 * rail, a circle round the avatar. A name or a line too long for the row is cut, and shown whole
 * from it.
 */
export function SidebarAccount(props: SidebarAccountProps) {
  const { name, avatar, detail, children } = props
  const onOpenChange = useSidebarMenuChange()
  return (
    <Menu
      side="top"
      align="start"
      onOpenChange={onOpenChange}
      trigger={
        <RowTrigger>
          <button type="button" className="cromma-shell-row cromma-shell-account">
            <span className="cromma-shell-avatar">
              <Avatar name={name}>{avatar}</Avatar>
            </span>
            <span className="cromma-shell-label">
              <Truncate>{name}</Truncate>
              {detail && (
                <span className="cromma-shell-account-detail">
                  <Truncate>{detail}</Truncate>
                </span>
              )}
            </span>
            <span className="cromma-shell-account-chevron">
              <ChevronDownGlyph />
            </span>
          </button>
        </RowTrigger>
      }
    >
      <MenuGroup label={name}>{children}</MenuGroup>
    </Menu>
  )
}
