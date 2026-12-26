import { useCallback } from 'react'

// Where the focus goes as what holds it changes, in every style: a control that leaves the page
// while it has the focus hands it on, and what the keyboard reaches in a row that scrolls is
// brought wholly into view.

/**
 * A ref for a control that may leave the page while it holds the focus (a form's Reset once the
 * draft is as saved, a Section's retry once what failed is read): as it leaves holding the
 * focus, the focus goes to `next`, rather than to the document, where the keyboard would start
 * again from the top. What takes no focus of its own (a heading) takes it for as long as it
 * holds it, and is no stop for Tab or a press before or after.
 */
export function useHandFocus(next: React.RefObject<HTMLElement | null>) {
  return useCallback(
    (element: HTMLElement | null) => {
      if (!element) return
      return () => {
        const to = next.current
        if (!to || element !== element.ownerDocument.activeElement) return
        if (!to.hasAttribute('tabindex') && to.tabIndex < 0) {
          to.tabIndex = -1
          to.addEventListener('blur', () => to.removeAttribute('tabindex'), { once: true })
        }
        to.focus()
      }
    },
    [next],
  )
}

/**
 * What a row that scrolls gives as `onFocus`: what the keyboard reaches in it is brought wholly
 * into view, as the browser does not scroll what is already partly in sight. What is pressed is
 * left where it is, so what is under the pointer stays the one pressed. A document that lays
 * nothing out (a test's) has nothing to scroll it with.
 */
export function focusIntoView(event: React.FocusEvent) {
  const reached = event.target
  if (reached instanceof HTMLElement && reached.matches(':focus-visible'))
    reached.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}
