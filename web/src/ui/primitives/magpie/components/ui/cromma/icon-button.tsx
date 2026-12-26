import { Button as BaseButton } from '@base-ui/react/button'
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { clsx } from 'clsx'

import { useBusyName } from '../contract/busy'
import type { IconButtonLinkProps, IconButtonProps, IconButtonSize } from '../contract/icon-button'
import { BUTTON_ICON, GLYPH_BUTTON } from './button'
import { Spinner } from './spinner'
import { Tooltip } from './tooltip'

// A button shown as an icon alone, drawn by styles/cromma/components/icon-button.css: CrommaCode's
// bare icon key (parts/button.css), a circle that lights under the pointer, its name in a tooltip.

const SIZES: Record<IconButtonSize, string> = {
  sm: 'cromma-icon-button-sm',
  md: 'cromma-icon-button-md',
  lg: 'cromma-icon-button-lg',
}

const look = (size: IconButtonSize) => clsx(GLYPH_BUTTON, SIZES[size])

/**
 * Disabled or loading, it stays where focus and the pointer reach it, so its tooltip still shows;
 * loading, the loader stands in the icon's place. A toggle that is on (`pressed`) stands on the
 * current place's fill, as CrommaCode's rail marks where one is.
 */
export function IconButton(props: IconButtonProps) {
  const { label, icon, size = 'md', side, keys, loading = false, pressed, disabled = false, className, ...rest } = props
  const busy = useBusyName(loading, { ...rest, 'aria-label': label })
  return (
    <Tooltip content={label} side={side} keys={keys}>
      <BaseButton
        {...rest}
        {...busy.button}
        aria-label={label}
        aria-pressed={pressed}
        disabled={disabled || loading}
        focusableWhenDisabled
        data-loading={loading || undefined}
        className={clsx(look(size), className)}
      >
        <span className={BUTTON_ICON}>{loading ? <Spinner /> : icon}</span>
        {busy.status && <span className="sr-only" {...busy.status} />}
      </BaseButton>
    </Tooltip>
  )
}

/**
 * A link in an IconButton's look: an `<a>`, or the router's link drawn in its place (`render`),
 * named in the same tooltip.
 */
export function IconButtonLink(props: IconButtonLinkProps) {
  const { label, icon, size = 'md', side, keys, className, render, ...rest } = props
  const link = useRender({
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>(
      {
        'aria-label': label,
        className: clsx(look(size), className),
        children: <span className={BUTTON_ICON}>{icon}</span>,
      },
      rest,
    ),
  })
  return (
    <Tooltip content={label} side={side} keys={keys}>
      {link}
    </Tooltip>
  )
}
