import { Input as BaseInput } from '@base-ui/react/input'
import { clsx } from 'clsx'

import type { SearchInputProps } from '../contract/search'
import { clearOnEscape } from '../contract/search'
import { useCommittedText } from '../contract/typing'
import { ClearButton } from './clear-button'
import { SearchGlyph } from './glyphs'
import { InputStack } from './input'
import { Spinner } from './spinner'

// A page's search of what it lists, as the one over CrommaCode's board, drawn by
// styles/cromma/components/search.css in the input's shell (styles/cromma/parts/input.css): the
// glass before what is typed, and at its end the cross that empties it once something is typed, or
// a loader in its place while the list follows. The end keeps its room while nothing stands there,
// so what is typed keeps its room as they come and go. A word composed through an input method
// reaches its caller once it is committed.

export function SearchInput(props: SearchInputProps) {
  const { value, onValueChange, searching = false, className, ...rest } = props
  const text = useCommittedText(value, onValueChange)
  const clear = () => onValueChange('')
  return (
    <div className={clsx('cromma-input cromma-search', className)}>
      <span className="cromma-search-glass">
        <SearchGlyph />
      </span>
      <InputStack placeholder={rest.placeholder}>
        <BaseInput
          {...rest}
          {...text}
          type="search"
          enterKeyHint="search"
          onKeyDown={clearOnEscape(value, clear)}
          className="cromma-input-control cromma-search-control"
        />
      </InputStack>
      <span className="cromma-search-end">
        {searching ? (
          <Spinner size="sm" />
        ) : (
          // The keyboard empties the field with Escape.
          value !== '' && <ClearButton onClear={clear} />
        )}
      </span>
    </div>
  )
}
