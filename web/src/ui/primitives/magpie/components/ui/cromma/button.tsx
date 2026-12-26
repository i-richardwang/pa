import { Button as BaseButton } from '@base-ui/react/button'
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { clsx } from 'clsx'

import { useBusyName } from '../contract/busy'
import type {
  ButtonSize,
  ButtonVariant,
  ButtonLinkProps as ContractLinkProps,
  ButtonProps as ContractProps,
} from '../contract/button'
import { hasContent } from '../contract/content'
import { Spinner } from './spinner'

// Buttons, as CrommaCode's keys, drawn by styles/cromma/parts/button.css: the secondary its plain
// key, the primary the same key in the ink, danger's the plain one with its words in red, the ghost
// bare words on a round light under the pointer.

const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'cromma-button-primary',
  secondary: 'cromma-button-secondary',
  ghost: 'cromma-button-ghost',
  danger: 'cromma-button-danger',
}

/** The contract's sizes, and CrommaCode's `pill`, 32px high, which stands in a pane's head. */
type Size = ButtonSize | 'pill'

const SIZES: Record<Size, string> = {
  sm: 'cromma-button-sm',
  md: 'cromma-button-md',
  lg: 'cromma-button-lg',
  pill: 'cromma-button-pill',
}

/** What a button holds, which sets its padding: words alone, an icon before or after them, or an icon alone. */
const CONTENT = {
  words: 'cromma-button-words',
  start: 'cromma-button-icon-start',
  end: 'cromma-button-icon-end',
  alone: 'cromma-button-icon-only',
}

const look = (variant: ButtonVariant = 'secondary', size: Size = 'md', content: keyof typeof CONTENT = 'words') =>
  clsx('cromma-button', SIZES[size], VARIANTS[variant], CONTENT[content])

/**
 * The bare icon key's classes, for a button that is Base UI's own part and not a Button (a
 * toolbar's), which its own class sizes (`--cromma-button-square`, `--cromma-button-icon-size`).
 * Its icon goes in a `BUTTON_ICON` box.
 */
export const GLYPH_BUTTON = 'cromma-button cromma-button-glyph'

/** The box an icon is drawn in, at its button's icon size. */
export const BUTTON_ICON = 'cromma-button-icon'

export type ButtonProps = Omit<ContractProps, 'size'> & {
  /** `md` unless given. */
  size?: Size | undefined
  /** The side of the words the icon is on: `start` unless given. */
  iconPosition?: 'start' | 'end' | undefined
}

/**
 * Loading, it keeps its size, the loader in its icon's place, or over its words where it has no
 * icon. Disabled, it lies flat and faint, and stays where focus and the pointer reach it, so a
 * tooltip on it still shows.
 */
export function Button(props: ButtonProps) {
  const {
    variant,
    size,
    icon,
    iconPosition = 'start',
    loading = false,
    disabled = false,
    className,
    children,
    ...rest
  } = props
  const busy = useBusyName(loading, rest)
  const labelled = hasContent(children)
  const content = icon ? (labelled ? iconPosition : 'alone') : 'words'
  return (
    <BaseButton
      {...rest}
      {...busy.button}
      disabled={disabled || loading}
      focusableWhenDisabled
      data-loading={loading || undefined}
      className={clsx(look(variant, size, content), className)}
    >
      {icon ? (
        <span className={BUTTON_ICON}>{loading ? <Spinner /> : icon}</span>
      ) : (
        loading && (
          <span className="cromma-button-busy">
            <Spinner />
          </span>
        )
      )}
      {labelled && (
        <span {...busy.label} className="cromma-button-label">
          {children}
        </span>
      )}
      {busy.status && <span className="sr-only" {...busy.status} />}
    </BaseButton>
  )
}

export type ButtonLinkProps = Omit<ContractLinkProps, 'size'> & {
  /** `md` unless given. */
  size?: Size | undefined
}

/** A link in a Button's looks and sizes: an `<a>`, or the router's link drawn in its place (`render`). */
export function ButtonLink(props: ButtonLinkProps) {
  const { variant, size, render, ...rest } = props
  return useRender({
    defaultTagName: 'a',
    render,
    props: mergeProps<'a'>({ className: look(variant, size) }, rest),
  })
}
