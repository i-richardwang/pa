import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { clsx } from 'clsx'

import { hasContent } from '../contract/content'
import { TORN, TORN_PIECE, TornPieces } from './torn'
import { Truncate, TruncateTrigger } from './truncate'

// A ticket, drawn by styles/cromma/components/ticket.css as CrommaCode lists a session: torn paper
// (torn.tsx) whose first piece is a striped band in a colour of the caller's, with an icon on
// a tile, the name and a short figure, over the pieces the caller gives it (TicketPiece), such as
// a row of figures (TicketFigures).

export interface TicketProps {
  /** What it stands for, its heading; a TicketLink where it opens that. Cut where it runs past the band, and shown whole on demand. */
  title: React.ReactNode
  /** What it is a ticket of: an icon, on a tile at the band's start, in the band's colour. */
  icon?: React.ReactNode | undefined
  /** A short figure at the band's end: its place, a count. */
  figure?: React.ReactNode | undefined
  /** The band's colour, any CSS colour a white name reads on; CrommaCode's coral unless given. */
  color?: string | undefined
  /** Where it sits in a layout, never how it looks. */
  className?: string | undefined
  /** TicketPieces, each torn from the one before it. */
  children?: React.ReactNode | undefined
}

export function Ticket(props: TicketProps) {
  const { title, icon, figure, color, className, children } = props
  // Its cut name is shown whole from the whole ticket, which its title's link covers.
  return (
    <TruncateTrigger wraps>
      <article
        style={color === undefined ? undefined : ({ '--cromma-ticket-color': color } as React.CSSProperties)}
        className={clsx(TORN, 'cromma-ticket', className)}
      >
        <TornPieces>
          <div className={clsx(TORN_PIECE, 'cromma-ticket-head')}>
            <div className="cromma-ticket-band">
              {hasContent(icon) && (
                <span aria-hidden="true" className="cromma-ticket-icon">
                  {icon}
                </span>
              )}
              <h3 className="cromma-ticket-title">
                <Truncate>{title}</Truncate>
              </h3>
              {hasContent(figure) && <span className="cromma-ticket-figure">{figure}</span>}
            </div>
          </div>
          {children}
        </TornPieces>
      </article>
    </TruncateTrigger>
  )
}

/** The way to what a ticket stands for, as its title: an `<a>`, or the router's link through `render`, its hit area the whole ticket. */
export function TicketLink(
  props: Omit<useRender.ComponentProps<'a'>, 'className' | 'style' | 'children'> & { children: React.ReactNode },
) {
  const { render, ...rest } = props
  return useRender({
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>({ className: 'cromma-ticket-link' }, rest),
  })
}

/** A piece of a ticket under its band. */
export function TicketPiece({ children }: { children: React.ReactNode }) {
  return <div className={clsx(TORN_PIECE, 'cromma-ticket-piece')}>{children}</div>
}

/** One of a ticket's figures: what it counts, its icon, and how many. */
export interface TicketFigure {
  /** What it counts, which a screen reader hears before the figure. */
  label: string
  icon: React.ReactNode
  value: React.ReactNode
}

/** A piece of a ticket holding its figures, each in a box as wide as the others. */
export function TicketFigures({ figures }: { figures: ReadonlyArray<TicketFigure> }) {
  return (
    <TicketPiece>
      <dl className="cromma-ticket-figures">
        {figures.map(({ label, icon, value }) => (
          <div key={label} className="cromma-ticket-count">
            <dt className="cromma-ticket-count-icon">
              <span aria-hidden="true">{icon}</span>
              <span className="sr-only">{label}</span>
            </dt>
            <dd className="cromma-ticket-count-value">{value}</dd>
          </div>
        ))}
      </dl>
    </TicketPiece>
  )
}
