import { clsx } from 'clsx'

import type { SpinnerProps, SpinnerSize } from '../contract/spinner'
import { SpinnerRoot } from '../contract/spinner'
import { Glyph } from './glyphs'

const SIZES: Record<SpinnerSize, string> = {
  sm: 'cromma-spinner-sm',
  md: 'cromma-spinner-md',
  lg: 'cromma-spinner-lg',
}

/**
 * Work under way, drawn by styles/cromma/components/spinner.css as CrommaCode's loader ("Starting
 * Claude Code…"): eight short rays, turning, in the ink of what holds it. A Button and an
 * IconButton show it in their icon's place.
 */
export function Spinner({ size = 'md', 'aria-label': label }: SpinnerProps) {
  return (
    <SpinnerRoot aria-label={label} className="cromma-spinner-named">
      <span aria-hidden="true" className={clsx('cromma-spinner', SIZES[size])}>
        <Glyph d="M12 2v4m4.2 1.8 2.9-2.9M18 12h4m-5.8 4.2 2.9 2.9M12 18v4m-7.1-2.9 2.9-2.9M2 12h4M4.9 4.9l2.9 2.9" />
      </span>
    </SpinnerRoot>
  )
}
