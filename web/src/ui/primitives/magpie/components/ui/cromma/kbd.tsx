import type { KbdProps } from '../contract/kbd'
import { useKeys } from '../contract/kbd'

/**
 * Keys to press, drawn by styles/cromma/components/kbd.css as CrommaCode lists a shortcut: the keys'
 * names joined by "+" in one cap, which is also how a screen reader hears them.
 */
export function Kbd({ keys }: KbdProps) {
  const { spoken } = useKeys(keys)
  return <kbd className="cromma-kbd">{spoken}</kbd>
}
