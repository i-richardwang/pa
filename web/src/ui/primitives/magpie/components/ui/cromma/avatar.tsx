import { Avatar as BaseAvatar } from '@base-ui/react/avatar'
import { clsx } from 'clsx'

import type { AvatarProps } from '../contract/avatar'

/** The hues a tile is filled in, the chart's own, in its order. */
const HUES = ['var(--color-chart-1)', 'var(--color-chart-2)', 'var(--color-chart-3)', 'var(--color-chart-4)']

/** The hue of a name: the same for the same name, wherever it is drawn. */
function hueOf(name: string) {
  let sum = 0
  for (const char of name) sum = (sum * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return HUES[sum % HUES.length]
}

/**
 * The contract's Avatar, drawn by styles/cromma/components/avatar.css as CrommaCode draws whoever
 * has no picture: a tile in a hue of the name's own, with the name's first letter on it. What it
 * is given in place of the letter is held in the same tile. Its height is what holds it sets
 * (`--cromma-avatar-size`), or a line's mark; `size="lg"`, cromma's own, is the tile CrommaCode's
 * profile page opens with.
 */
export function Avatar(props: AvatarProps & { size?: 'md' | 'lg' | undefined }) {
  const { name, size = 'md', className, children } = props
  const written = name.trim()
  const given = children !== undefined
  return (
    <BaseAvatar.Root
      aria-hidden="true"
      style={given ? undefined : ({ '--cromma-avatar-ground': hueOf(written) } as React.CSSProperties)}
      className={clsx('cromma-avatar', size === 'lg' && 'cromma-avatar-lg', className)}
    >
      {given ? (
        children
      ) : (
        <BaseAvatar.Fallback className="cromma-avatar-letter">
          {Array.from(written)[0]?.toUpperCase()}
        </BaseAvatar.Fallback>
      )}
    </BaseAvatar.Root>
  )
}
