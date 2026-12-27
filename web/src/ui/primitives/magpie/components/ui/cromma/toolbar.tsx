import { Toolbar as BaseToolbar } from '@base-ui/react/toolbar'
import { clsx } from 'clsx'

import type { ToolbarButtonProps, ToolbarProps } from '../contract/toolbar'
import { BUTTON_ICON, GLYPH_BUTTON } from './button'
import { Tooltip } from './tooltip'

// The few controls floating over a drawing, drawn by styles/cromma/components/toolbar.css as the
// strip CrommaCode floats over its map: a round band in a thin edge, each control a bare icon key
// named in a tooltip under it. Base UI's Toolbar gives it one stop for Tab and the arrow keys
// between its buttons.

export function Toolbar(props: ToolbarProps) {
  const { className, ...rest } = props
  return <BaseToolbar.Root {...rest} className={clsx('cromma-toolbar', className)} />
}

/**
 * One of its buttons, drawn as an IconButton of the middle size, its name in a tooltip under it
 * with its keys. Disabled, it stays in reach of the arrow keys.
 */
export function ToolbarButton(props: ToolbarButtonProps) {
  const { label, icon, keys, ...rest } = props
  return (
    <Tooltip content={label} side="bottom" keys={keys}>
      <BaseToolbar.Button {...rest} aria-label={label} className={clsx(GLYPH_BUTTON, 'cromma-toolbar-button')}>
        <span className={BUTTON_ICON}>{icon}</span>
      </BaseToolbar.Button>
    </Tooltip>
  )
}
