import { clsx } from 'clsx'
import { CircleAlert } from 'lucide-react'
import { useId, useRef } from 'react'

import { useHandFocus } from '../contract/focus'
import { useLabels } from '../contract/labels'
import type { Retry, SectionContent, SectionEmptyProps, SectionProps } from '../contract/section'
import { SectionOutline, useSectionBody, useSectionHeading } from '../contract/section'
import { Button } from './button'

// A section, drawn by styles/cromma/components/section.css as a group of CrommaCode's settings: its
// title a small label in capitals over a hairline card, with the line under it and its controls
// at their end. What the section holds stands in a body that fills the card, the frame of what
// it holds (docs/contract.md, Frames), which fades while that is read again; inside another
// frame, the section is a titled group, its card let go.

/** How the body holds what it holds; rows and a table, which run to its edges, need no class of their own. */
const CONTENT: Partial<Record<SectionContent, string>> = { figure: 'cromma-section-figure' }

/** Rows run edge to edge on the card and keep their own inset; a figure is inset as far; a Table is clipped to the card's corners. */
export function Section(props: SectionProps) {
  const { title, description, actions, variant, failure, children } = props
  const titleId = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const { Heading, inner } = useSectionHeading()
  const { content, body } = useSectionBody(props)
  return (
    <section aria-labelledby={titleId} className="cromma-section">
      <header className="cromma-section-header">
        <div className="cromma-section-heading">
          <Heading
            ref={heading}
            id={titleId}
            className={clsx('cromma-section-title', variant === 'danger' && 'cromma-section-title-danger')}
          >
            {title}
          </Heading>
          {description && <p className="cromma-section-description">{description}</p>}
        </div>
        {actions && <div className="cromma-section-actions">{actions}</div>}
      </header>
      <div className="cromma-section-card">
        <div {...body} className={clsx('cromma-section-body', CONTENT[content])}>
          {failure ? (
            <SectionFailure {...failure} heading={heading} />
          ) : (
            <SectionOutline value={inner}>{children}</SectionOutline>
          )}
        </div>
      </div>
    </section>
  )
}

/** The one quiet line the card says in place of what it does not have, where a row's words would start. */
export function SectionEmpty({ children }: SectionEmptyProps) {
  return <p className="cromma-section-empty">{children}</p>
}

/**
 * In place of what could not be read: that it could not be, in danger's ink after CrommaCode's mark
 * for an error, and at the line's end a small button that reads it again, at work while it does.
 * Once it is read, the button goes, and where it held the focus the section's title takes it.
 */
function SectionFailure({
  onRetry,
  retrying,
  heading,
}: Retry & { heading: React.RefObject<HTMLHeadingElement | null> }) {
  const labels = useLabels()
  const retry = useHandFocus(heading)
  return (
    <div className="cromma-section-failure">
      <p className="cromma-section-failed">
        <CircleAlert aria-hidden="true" strokeWidth={1.75} />
        {labels.readFailed}
      </p>
      <Button ref={retry} size="sm" loading={retrying} onClick={onRetry}>
        {labels.retry}
      </Button>
    </div>
  )
}
