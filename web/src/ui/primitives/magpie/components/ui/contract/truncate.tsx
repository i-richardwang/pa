import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip'
import { useRender } from '@base-ui/react/use-render'
import { createContext, use, useState } from 'react'

import { useTooltipParts } from './tooltip'

// Words given a line, or a few, and cut short where they run past them, in every style: a place
// in the sidebar, a choice shown in its trigger, a cell of a table laid out by its columns'
// widths, a card's title. What is cut is not lost. While the words are cut, the style's tooltip
// shows them whole, as the pointer rests on them, or on the control, the card or the row they
// are in, and as a control there takes the keyboard's focus. Whether they are cut is measured
// only then (the words run past their box, across or down), so words that fit show no tooltip,
// and nothing watches their size meanwhile. The words are in the page whole, so a screen reader
// reads them once: the tooltip is not given as their description, and nothing takes the focus
// for it that would not take it otherwise. A screen that cannot hover has no tooltip, so there
// words wrap whole instead, but for words in a control that leads somewhere or opens something,
// which keep its line: where it leads, or what it opens, shows them whole.
//
// A style draws its Truncate on TruncateRoot round the element holding the words. A control
// holding a Truncate among other things (an icon, a chevron) has TruncateRoot round it, as has
// what holds several Truncates, any of which a link stretched over it would cover (a card, a
// side panel's entry, a table's row): the tooltip opens from the whole of it, a line to each
// Truncate cut, and the words drawn in it are only drawn. The card stands over the first words
// cut that show, not over the whole of what it opens from, which may be a row wider than its
// frame, and clear of what it opens from, its edge and its ring.

export interface TruncateProps {
  /** The words: text, or the inline elements it is made of, such as a link. */
  children: React.ReactNode
  /** How many lines they take before they are cut: one unless given. */
  lines?: number | undefined
}

/** The mark on what holds a Truncate's words, which a style's sheet draws them by: how many lines they take. */
const TRUNCATE = 'data-truncate'

/**
 * What a style's Truncate puts on the element holding its words: how many lines they take, and
 * whether they wrap whole where nothing can hover (TruncateRoot's `wraps`).
 */
export const truncateProps = (lines: number, wraps: boolean) => ({
  [TRUNCATE]: lines,
  'data-truncate-wraps': wraps ? '' : undefined,
})

/**
 * Whether words held by `element` (a Truncate's) are cut: on one line, where they run past its
 * end; over several, where a line runs past its foot. A line's glyphs may reach a little over or
 * under the line itself where it is set tight, which cuts no word, so a line past the foot is
 * one that runs at least half a line past it.
 */
function isCut(element: Element) {
  if (element.scrollWidth > element.clientWidth) return true
  if (element.getAttribute(TRUNCATE) === '1') return false
  const line = Number.parseFloat(getComputedStyle(element).lineHeight) || 0
  return element.scrollHeight - element.clientHeight > line / 2
}

/** What holds the words of each Truncate in `element`, itself included, that are cut short as it is now. */
function cutHolders(element: Element): Element[] {
  const holders = [...(element.matches(`[${TRUNCATE}]`) ? [element] : []), ...element.querySelectorAll(`[${TRUNCATE}]`)]
  return holders.filter(isCut)
}

/** What a style's card of cut words stands at: where words cut show, measured afresh as the page moves. */
export interface TruncateAnchor {
  getBoundingClientRect: () => DOMRectReadOnly
  /** The element holding the words, whose scrolling and clipping the card follows. */
  contextElement: Element
}

/** The values of `overflow` that keep what runs past an element's padding out of view. */
const CLIPPING = new Set(['hidden', 'clip', 'auto', 'scroll'])

/**
 * Where `holder`'s words show: its box, less what of it what holds it clips or scrolls out of
 * view (a table scrolled sideways inside its frame); `null` where none of them shows.
 */
function shownBox(holder: Element): DOMRectReadOnly | null {
  let { left, top, right, bottom } = holder.getBoundingClientRect()
  for (let frame = holder.parentElement; frame; frame = frame.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(frame)
    const across = CLIPPING.has(overflowX)
    const down = CLIPPING.has(overflowY)
    if (!across && !down) continue
    const outer = frame.getBoundingClientRect()
    const inner = { left: outer.left + frame.clientLeft, top: outer.top + frame.clientTop }
    if (across) {
      left = Math.max(left, inner.left)
      right = Math.min(right, inner.left + frame.clientWidth)
    }
    if (down) {
      top = Math.max(top, inner.top)
      bottom = Math.min(bottom, inner.top + frame.clientHeight)
    }
  }
  return right > left && bottom > top ? new DOMRect(left, top, right - left, bottom - top) : null
}

/**
 * The card's anchor, measured afresh as the page moves: across, `holder`'s words as far as they
 * show (the whole of them while none does), so the card stands over the words a reader sees;
 * down, what it opens from (`opener`: a field, a row, a card), so it stands clear of that, its
 * edge and its ring, rather than over the words' own line inside it.
 */
function anchorAt(holder: Element, opener: Element): TruncateAnchor {
  return {
    contextElement: holder,
    getBoundingClientRect: () => {
      const across = shownBox(holder) ?? holder.getBoundingClientRect()
      const down = shownBox(opener) ?? opener.getBoundingClientRect()
      return new DOMRect(across.left, down.top, across.width, down.height)
    },
  }
}

/** Whether the words of a Truncate drawn here wrap whole where nothing can hover, as the TruncateRoot round it says. */
const WRAPS = createContext<boolean | null>(null)

/**
 * Whether the words of a Truncate drawn here wrap whole where nothing can hover (TruncateRoot's
 * `wraps`); `null` where no TruncateRoot is round it, so the Truncate is its own.
 */
export const useWraps = () => use(WRAPS)

type TruncateRootProps = Omit<BaseTooltip.Trigger.Props, 'render' | 'children' | 'handle' | 'payload'> & {
  /**
   * The element the tooltip opens from, which keeps its own role, name and behaviour: a control
   * a Truncate is in, or what holds Truncates. Given as a component, it passes on the props and
   * the ref it is handed to the element it draws.
   */
  children: React.ReactElement
  /**
   * Where nothing can hover, the words in `children` wrap whole, as nothing there shows them: it
   * is no control (a Truncate's own, a card, a row), or a control that leads nowhere and opens
   * nothing (a column's sort, a legend's toggle, a copy). Otherwise they keep the control's line,
   * shown whole where it leads or in what it opens (a place's page, a Select's list).
   */
  wraps?: boolean | undefined
  /**
   * The style's tooltip round the cut words, whole: one line of the card to each Truncate cut,
   * standing at `anchor`: over the first of them that shows, as far as it shows (a row's name may
   * be scrolled out of its frame while its other cells are read), and clear of what it opens from.
   */
  card: (words: readonly string[], anchor: TruncateAnchor | undefined) => React.ReactNode
}

/**
 * Base UI's tooltip on `children`, opening (as the pointer rests on it, or on the keyboard's
 * focus) only while the words of a Truncate in it are cut, measured as it would open, and showing
 * those words whole in the style's `card`, over the first words cut that show and clear of
 * `children`. A Truncate inside draws only its words. The rest of the trigger's props (how long
 * the pointer rests before it opens) are the style's, and what a part rendering it hands it.
 */
export function TruncateRoot({ children, wraps = false, card, ...trigger }: TruncateRootProps) {
  const [cut, setCut] = useState<{ words: readonly string[]; anchor?: TruncateAnchor }>({ words: [] })
  const { root } = useTooltipParts((open, details) => {
    if (!open) return
    const opener = details.trigger
    const holders = opener ? cutHolders(opener) : []
    const at = holders.find((holder) => shownBox(holder) !== null) ?? holders[0]
    if (!opener || !at) details.cancel()
    else setCut({ words: holders.map((holder) => holder.textContent ?? ''), anchor: anchorAt(at, opener) })
  })
  return (
    <WRAPS value={wraps}>
      <BaseTooltip.Root {...root}>
        <BaseTooltip.Trigger {...trigger} render={(props) => <Opener element={children} props={props} />} />
        {card(cut.words, cut.anchor)}
      </BaseTooltip.Root>
    </WRAPS>
  )
}

/**
 * `element` given the tooltip trigger's props, but for its mark that the tooltip is open: a
 * control may open a popup of its own (a Select's list, an account's menu), which is what that
 * mark on it says is open, and what its sheet draws it open by.
 */
function Opener({ element, props }: { element: React.ReactElement; props: React.HTMLAttributes<HTMLElement> }) {
  const { 'data-popup-open': _tooltipOpen, ...rest } = props as typeof props & { 'data-popup-open'?: string }
  return useRender({ render: element, props: rest })
}

declare module './components' {
  interface Contract {
    Truncate: TruncateProps
  }
}
