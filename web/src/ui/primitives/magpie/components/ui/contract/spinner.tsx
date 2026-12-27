import { Progress } from '@base-ui/react/progress'

import { useLabels } from './labels'

/** Beside a small label or a status (`sm`), in a field or a line of text (`md`), on its own in a panel (`lg`). */
export type SpinnerSize = 'sm' | 'md' | 'lg'

/**
 * A sign that work of no known length is under way, sized for where it sits and coloured as
 * the style draws it there. It keeps turning for a reader who prefers less motion: still, it
 * would read as stuck.
 *
 * Unnamed, it is hidden from assistive technology, as where it sits already says so: a button
 * that is loading says it in its name, a region being filled is `aria-busy`. Named, it is said
 * to a screen reader as a progress bar whose end is not known, by that name.
 */
export interface SpinnerProps {
  /** `md` unless given. */
  size?: SpinnerSize | undefined
  /** What is under way, where nothing else says it: "Loading results". */
  'aria-label'?: string | undefined
}

/**
 * What a style draws its spinner inside. Unnamed, it adds nothing: the drawing, hidden from
 * assistive technology, stands alone. Named, it is Base UI's progress with no value, read out
 * by that name as a progress bar whose end is not known, its value as `Labels.inProgress`, the
 * drawing inside it.
 */
export function SpinnerRoot(props: {
  'aria-label'?: string | undefined
  className: string
  children: React.ReactNode
}) {
  const labels = useLabels()
  const { 'aria-label': label, className, children } = props
  if (label === undefined) return children
  return (
    <Progress.Root
      value={null}
      aria-label={label}
      getAriaValueText={() => labels.inProgress}
      render={<span />}
      className={className}
    >
      {children}
    </Progress.Root>
  )
}

declare module './components' {
  interface Contract {
    Spinner: SpinnerProps
  }
}
