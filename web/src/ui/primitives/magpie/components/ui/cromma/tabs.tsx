import { Tabs as BaseTabs } from '@base-ui/react/tabs'
import { clsx } from 'clsx'

import type { TabLinkProps, TabProps, TabsListProps, TabsPanelProps, TabsProps } from '../contract/tabs'
import { tabLinkProps, useTabsList } from '../contract/tabs'
import { TRACK_ITEM, TRACK_THUMB, TrackWords, trackClass, trackRowClass } from './track'
import { TruncateTrigger } from './truncate'

// Views of one thing side by side, as CrommaCode heads a pane with them: drawn on the groove
// (styles/cromma/parts/track.css), with what is its own in styles/cromma/components/tabs.css,
// the selected tab on the thumb, in a row that scrolls where the tabs outgrow it. A tab is never
// wider than the track: its words are cut, and shown whole on demand.

export function Tabs(props: TabsProps) {
  const { className, ...rest } = props
  return <BaseTabs.Root {...rest} className={clsx('cromma-tabs', className)} />
}

/**
 * The list is the track's row, on its ground. The thumb is Base UI's indicator, placed by the
 * variables it writes, before hydration too, so the selected tab stands on its plate from the
 * first frame; Base UI hides it until it is placed, so the row's thumb is always measured. The
 * tab the keyboard reaches, and the one selected, are brought into view.
 */
export function TabsList(props: TabsListProps) {
  const { children, ...list } = useTabsList(props)
  return (
    <div className={trackClass('views')}>
      <BaseTabs.List {...list} data-measured="" className={trackRowClass('scrolls')}>
        <BaseTabs.Indicator renderBeforeHydration className={clsx(TRACK_THUMB, 'cromma-tabs-indicator')} />
        {children}
      </BaseTabs.List>
    </div>
  )
}

export function Tab(props: TabProps) {
  const { children, ...rest } = props
  return (
    <TruncateTrigger>
      <BaseTabs.Tab {...rest} className={TRACK_ITEM}>
        <TrackWords>{children}</TrackWords>
      </BaseTabs.Tab>
    </TruncateTrigger>
  )
}

/** A tab that is a link: an `<a>`, or the router's link given as `render`. */
export function TabLink(props: TabLinkProps) {
  return (
    <TruncateTrigger>
      <BaseTabs.Tab {...tabLinkProps(props)} className={TRACK_ITEM}>
        <TrackWords>{props.children}</TrackWords>
      </BaseTabs.Tab>
    </TruncateTrigger>
  )
}

export function TabsPanel(props: TabsPanelProps) {
  const { className, ...rest } = props
  return <BaseTabs.Panel {...rest} className={clsx('cromma-tabs-panel', className)} />
}
