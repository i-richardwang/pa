import { Select as BaseSelect } from '@base-ui/react/select'
import { clsx } from 'clsx'
import { useRef } from 'react'

import type { SelectProps as ContractProps, SelectValue } from '../contract/select'
import { selectKey } from '../contract/select'
import { ChevronDownGlyph, TickGlyph } from './glyphs'
import { PopupAlign } from './popup-align'
import { PopupArea } from './popup-area'
import { triggerBox } from './trigger'
import { Truncate, TruncateTrigger } from './truncate'

// One choice from a list, as CrommaCode's settings offer one: the key a choice is shown on
// (styles/cromma/parts/trigger.css), and under it the list (listbox.css and
// styles/cromma/components/select.css), the chosen option standing on the light, ticked at its
// end.

/** The contract's Select, with what only cromma's takes. */
export type SelectProps<Value extends SelectValue = string> = ContractProps<Value> & {
  /**
   * `key` unless given. `quiet` is the choice in words alone, as wide as they are, lit under the
   * pointer and while its list is open: among other quiet controls, as in CrommaCode's composer.
   * It has one size, its own.
   */
  variant?: 'key' | 'quiet' | undefined
}

/** A choice from a short list. Space, Enter and the arrow keys open it. */
export function Select<Value extends SelectValue = string>(props: SelectProps<Value>) {
  const {
    options,
    value,
    defaultValue,
    onValueChange,
    disabled = false,
    placeholder,
    'aria-label': label,
    name,
    size = 'md',
    variant = 'key',
    className,
  } = props
  const look = variant === 'quiet' ? 'quiet' : size
  const small = look !== 'md'
  const box = useRef<HTMLSpanElement>(null)

  return (
    <span ref={box} className={clsx(triggerBox(look), className)}>
      <BaseSelect.Root<Value>
        items={options}
        value={value}
        defaultValue={defaultValue}
        // Base UI reports null only for an option whose value is null, so what it reports is a Value.
        onValueChange={(next) => onValueChange?.(next as Value)}
        disabled={disabled}
        name={name}
      >
        <TruncateTrigger>
          <BaseSelect.Trigger aria-label={label} className="cromma-trigger-control">
            <span className="cromma-trigger-value">
              <Truncate>
                <BaseSelect.Value placeholder={placeholder} />
              </Truncate>
            </span>
            <BaseSelect.Icon className="cromma-trigger-chevron">
              <ChevronDownGlyph />
            </BaseSelect.Icon>
          </BaseSelect.Trigger>
        </TruncateTrigger>
        <BaseSelect.Portal>
          <PopupAlign box={box}>
            {(align) => (
              <BaseSelect.Positioner
                side="bottom"
                align={align}
                sideOffset={5}
                alignItemWithTrigger={false}
                className="cromma-listbox-positioner"
              >
                <BaseSelect.Popup
                  className={clsx(
                    'cromma-menu-surface cromma-listbox cromma-select-popup',
                    small && 'cromma-select-popup-small',
                  )}
                >
                  <PopupArea>
                    <BaseSelect.List className={clsx('cromma-listbox-list', small && 'cromma-select-list-small')}>
                      {options.map((option) => (
                        <BaseSelect.Item
                          key={selectKey(option.value)}
                          value={option.value}
                          disabled={option.disabled}
                          className="cromma-listbox-item cromma-select-item"
                        >
                          <BaseSelect.ItemText className="cromma-listbox-item-label">
                            {option.label}
                          </BaseSelect.ItemText>
                          <BaseSelect.ItemIndicator className="cromma-listbox-item-tick">
                            <TickGlyph />
                          </BaseSelect.ItemIndicator>
                        </BaseSelect.Item>
                      ))}
                    </BaseSelect.List>
                  </PopupArea>
                </BaseSelect.Popup>
              </BaseSelect.Positioner>
            )}
          </PopupAlign>
        </BaseSelect.Portal>
      </BaseSelect.Root>
    </span>
  )
}
