import type { Button } from '@base-ui/react/button'
import type { useRender } from '@base-ui/react/use-render'

// What a button is in every style: Base UI's Button, which a style dresses, for what acts, and
// a link in the same looks for what takes the viewer elsewhere. Base UI keeps the two apart, as
// a button and a link are different things to a keyboard and a screen reader, and so does the
// contract. A style draws them its own way and may take more (a look or a size only it has); an
// app that keeps to this is drawn by any of them.

/**
 * What a button is for, which each style draws as its source does: the one action a screen
 * leads to (`primary`, at most one in view), an action among others (`secondary`), one
 * repeated on every row (`ghost`), and one that cannot be undone (`danger`).
 */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

/** In a row or a dialog's foot (`sm`), a header or a form's Save (`md`), a form that has the screen to itself (`lg`). */
export type ButtonSize = 'sm' | 'md' | 'lg'

/** How a button looks, whether it acts (Button) or takes the viewer elsewhere (ButtonLink). */
interface ButtonLook {
  /** `secondary` unless given. */
  variant?: ButtonVariant | undefined
  /** `md` unless given. */
  size?: ButtonSize | undefined
}

/**
 * Base UI's Button, so it takes what that takes, less what would redraw it. It does not submit
 * the form it is in unless told to (`type="submit"`). Disabled, it stays in the Tab order and
 * under the pointer (so a tooltip on it still shows), is said to be unavailable
 * (`aria-disabled`), and a press does nothing, as while it is loading.
 */
export interface ButtonProps
  extends Omit<Button.Props, 'className' | 'style' | 'render' | 'nativeButton' | 'focusableWhenDisabled'>,
    ButtonLook {
  /** The leading icon, which the button sizes; while loading, the sign of work under way takes its place. */
  icon?: React.ReactNode | undefined
  /**
   * Work the press started is under way: the button shows it, says it in its name
   * (`Labels.inProgress`), keeps the focus it had, and takes no further press.
   */
  loading?: boolean | undefined
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

/**
 * A link drawn as a Button: an `<a>`, or the router's link in its place (`render`), so that
 * going from page to page stays the router's, checked against the app's routes. It has none
 * of a button's states for work under way, as a link starts none.
 */
export interface ButtonLinkProps extends Omit<useRender.ComponentProps<'a'>, 'style'>, ButtonLook {}

declare module './components' {
  interface Contract {
    Button: ButtonProps
    ButtonLink: ButtonLinkProps
  }
}
