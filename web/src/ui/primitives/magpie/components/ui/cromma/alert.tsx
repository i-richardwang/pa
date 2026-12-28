import { clsx } from 'clsx'
import type { LucideIcon } from 'lucide-react'
import { CircleAlert, CircleCheck, Info } from 'lucide-react'

import type { AlertProps } from '../contract/alert'
import { hasContent } from '../contract/content'
import type { Tone } from '../contract/tone'

// A notice in the page, drawn by styles/cromma/components/alert.css as the strip CrommaCode says its
// work in over the message field ("Starting Claude Code…"), in each tone's colour: a flat wash of
// it, the mark and the title in it, and the way forward at its end.

// What is wrong and what to watch wear CrommaCode's one mark for an error.
const MARKS = {
  neutral: Info,
  info: Info,
  success: CircleCheck,
  warning: CircleAlert,
  danger: CircleAlert,
} satisfies Record<Tone, LucideIcon>

/** The contract's Alert. */
export function Alert(props: AlertProps) {
  const { tone = 'info', title, description, role, className, children } = props
  const Mark = MARKS[tone]
  return (
    <div role={role} className={clsx('cromma-alert', `cromma-alert-${tone}`, className)}>
      <span aria-hidden="true" className="cromma-alert-mark">
        <Mark strokeWidth={1.75} />
      </span>
      <div className="cromma-alert-content">
        <div className="cromma-alert-title">{title}</div>
        {hasContent(description) && <div className="cromma-alert-description">{description}</div>}
      </div>
      {hasContent(children) && <div className="cromma-alert-action">{children}</div>}
    </div>
  )
}
