import { mergeProps } from '@base-ui/react/merge-props'
import type { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { useImperativeHandle, useRef } from 'react'

import { useScrollingRow } from './scrolling-row'

// Views of one thing side by side, in every style: Base UI's Tabs, which a style dresses. It is
// composed as Base UI's is, the caller writing the list of tabs (TabsList, Tab, TabLink) and a
// panel to each (TabsPanel), since what a panel holds is anything the app draws. To a keyboard
// and a screen reader the list is a `tablist`, each tab a `tab` that says whether it is the
// selected one, each panel a `tabpanel` named by its tab. The list is one stop for Tab, which
// lands on the selected tab; the arrow keys move between tabs, reaching a disabled one too so
// it is found and read, and Enter or Space selects the one reached. How the selected tab is
// marked, and how the mark goes to the next one selected, is the style's.

/**
 * Base UI's Tabs.Root, so it takes what that takes, less what would redraw it. Its tabs are
 * named by strings; it holds which is selected by itself (`defaultValue`, the first enabled
 * tab unless given) or is told it (`value`).
 */
export interface TabsProps
  extends Omit<
    BaseTabs.Root.Props,
    'className' | 'style' | 'render' | 'orientation' | 'value' | 'defaultValue' | 'onValueChange'
  > {
  /** The selected tab's value, where the app holds it: its panel is the one shown. */
  value?: string | undefined
  /** The tab selected at first, where the app leaves it to the tabs. */
  defaultValue?: string | undefined
  /** Another tab was selected, by a press or the keyboard: its value. */
  onValueChange?: ((value: string) => void) | undefined
  /** Its list and its panels. */
  children: React.ReactNode
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

/**
 * The row of tabs, Base UI's Tabs.List, under which the style draws the mark of the selected
 * one. The arrow keys move focus only, and Enter or Space selects, unless `activateOnFocus`.
 */
export interface TabsListProps extends Omit<BaseTabs.List.Props, 'className' | 'style' | 'render'> {
  /** Its tabs: Tab, TabLink. */
  children: React.ReactNode
}

/**
 * What a style's TabsList gives Base UI's list: a row that brings the selected tab, and the one
 * the keyboard reaches, into view (useScrollingRow), whose element the caller's `ref` is given.
 */
export function useTabsList({ ref, onFocus, ...props }: TabsListProps) {
  const row = useRef<HTMLDivElement>(null)
  const scrolling = useScrollingRow(row, 'data-active')
  useImperativeHandle(ref, () => row.current!, [])
  return { ...props, ...mergeProps<'div'>({ onFocus }, scrolling), ref: row }
}

/**
 * One tab, Base UI's Tabs.Tab, a button, so it takes what that takes, less what would redraw
 * it. A disabled one is shown, and cannot be selected.
 */
export interface TabProps
  extends Omit<BaseTabs.Tab.Props, 'className' | 'style' | 'render' | 'nativeButton' | 'value'> {
  /** What selecting it reports, and the panel it shows. */
  value: string
  /** What it is called, shown on it and its name to a screen reader. */
  children: React.ReactNode
}

/**
 * A tab that takes the viewer to another address, as tabs over a page's sub-pages do: Base UI's
 * Tabs.Tab drawn as an `<a>` (`href`), or the router's link in its place (`render`), as
 * ButtonLink is, so going from page to page stays the router's. The tabs' `value` is then the
 * current address's, which the app reads from its router.
 */
export interface TabLinkProps extends Omit<BaseTabs.Tab.Props, 'className' | 'style' | 'nativeButton' | 'value'> {
  /** The tab's value, which the tabs are given while its address is the current one. */
  value: string
  /** Where it goes, for a plain `<a>`; a router's link given as `render` carries its own. */
  href?: string | undefined
  /** What it is called, shown on it and its name to a screen reader. */
  children: React.ReactNode
}

/**
 * What Base UI's Tabs.Tab is handed for a TabLink in every style: no button of its own, and an
 * `<a>` to its `href` unless the router's link is given as `render`.
 */
export function tabLinkProps(props: TabLinkProps): BaseTabs.Tab.Props {
  const { href, render, ...rest } = props
  return { ...rest, nativeButton: false, render: render ?? ((anchor) => <a {...anchor} href={href} />) }
}

/**
 * What one tab shows, Base UI's Tabs.Panel: shown while its tab is selected, and otherwise
 * taken out of the document unless `keepMounted`.
 */
export interface TabsPanelProps extends Omit<BaseTabs.Panel.Props, 'className' | 'style' | 'render' | 'value'> {
  /** The value of the tab it belongs to. */
  value: string
  /** What it holds. */
  children?: React.ReactNode | undefined
  /** Where it sits in a layout (a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Tab: TabProps
    TabLink: TabLinkProps
    Tabs: TabsProps
    TabsList: TabsListProps
    TabsPanel: TabsPanelProps
  }
}
