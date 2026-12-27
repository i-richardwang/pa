import { useRef, useState } from 'react'

// Text typed through an input method (a pinyin or a kana keyboard), in every style. While a
// word is being composed, the keys pressed are the input method's, and what the field shows is
// not yet what was typed. So a key a field acts on is acted on only outside a composition, and a
// field whose caller acts on each change (a search as it is typed) is told only what was
// committed, as Base UI's Combobox keeps its own input.

/**
 * Whether a key belongs to a composition under way, and so is the input method's. `isComposing`
 * says so where the browser keeps the UI Events order; Safari sends the key that ends a
 * composition after the composition has ended, reported as an input method's keys are, by key
 * code 229.
 */
export function composing(event: React.KeyboardEvent | KeyboardEvent) {
  const key = 'nativeEvent' in event ? event.nativeEvent : event
  return key.isComposing || key.keyCode === 229
}

/**
 * Android's keyboards compose every word they suggest, so holding a composition back there would
 * hold back all typing; Base UI's Combobox does not hold it back there either.
 */
const composesEveryWord = () => typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)

type TextElement = HTMLInputElement | HTMLTextAreaElement

/**
 * What a text field whose value its caller holds takes, so that the caller is told only what is
 * committed: while a word is composed the field shows it as the input method has it, and
 * `onValueChange` hears it once it is committed; outside a composition it hears every change.
 */
export function useCommittedText<E extends TextElement = HTMLInputElement>(
  value: string,
  onValueChange: (value: string) => void,
) {
  const composition = useRef(false)
  const [composed, setComposed] = useState<string | null>(null)
  return {
    value: composed ?? value,
    onCompositionStart: (event: React.CompositionEvent<E>) => {
      if (composesEveryWord()) return
      composition.current = true
      setComposed(event.currentTarget.value)
    },
    onChange: (event: React.ChangeEvent<E>) => {
      if (composition.current) setComposed(event.currentTarget.value)
      else onValueChange(event.currentTarget.value)
    },
    onCompositionEnd: (event: React.CompositionEvent<E>) => {
      if (!composition.current) return
      composition.current = false
      setComposed(null)
      onValueChange(event.currentTarget.value)
    },
  }
}
