import { Button as BaseButton } from '@base-ui/react/button'

import { useLabels } from '../contract/labels'
import { BUTTON_ICON, GLYPH_BUTTON } from './button'
import { CrossGlyph } from './glyphs'

/**
 * The key that closes what floats over the page, in the corner of CrommaCode's dialogs: a bare
 * circle 36px across that lights under the pointer, drawn by styles/cromma/components/
 * close-button.css. It names itself in the browser's own tip (`title`), so it raises no card over
 * the dialog and Escape closes the dialog at once. Render it through the closing part:
 * `<Dialog.Close render={<CloseButton />} />`.
 */
export function CloseButton(props: Omit<React.ComponentProps<'button'>, 'children' | 'className' | 'style'>) {
  const labels = useLabels()
  const { 'aria-label': label = labels.close, title = label, ...rest } = props
  return (
    <BaseButton {...rest} aria-label={label} title={title} className={`${GLYPH_BUTTON} cromma-close-button`}>
      <span className={BUTTON_ICON}>
        <CrossGlyph />
      </span>
    </BaseButton>
  )
}
