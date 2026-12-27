import { Autocomplete } from '@base-ui/react/autocomplete'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useId, useRef } from 'react'

import type { CommandGroup, CommandItem, CommandPaletteProps } from '../contract/command'
import { CommandPaletteRoot, openInTab, resultCount, resultProps } from '../contract/command'
import { useLabels } from '../contract/labels'
import { useOverlayParts } from '../contract/overlay'
import { SearchStatus } from '../contract/search'
import { CloseButton } from './close-button'
import { SearchGlyph } from './glyphs'
import { InputStack } from './input'
import { ScrollArea } from './scroll-area'
import { Skeleton } from './skeleton'

// The command palette, drawn by styles/cromma/components/command.css. CrommaCode has none; it is made
// of what CrommaCode has: a dialog's card over the scrim, the search of its provider dialog at the
// head, a glass beside a field, and what was found in rows as its list of commands has them, in
// groups under their names. While an answer is on its way, what was found last stays, faded, until
// it comes; where nothing has been found yet, rows of placeholder stand in its place.

/** The rows of placeholder shown while the first answer is on its way. */
const PLACEHOLDERS = [1, 2, 3, 4]

function Placeholders() {
  return (
    <div aria-hidden="true">
      {PLACEHOLDERS.map((at) => (
        <div key={at} className="cromma-command-placeholder">
          <Skeleton className="cromma-command-placeholder-bar" />
        </div>
      ))}
    </div>
  )
}

/**
 * The palette hangs in Base UI's dialog viewport from near the window's top, so the field stays
 * where it is as what was found grows and shrinks under it.
 */
export function CommandPalette(props: CommandPaletteProps) {
  const labels = useLabels()
  const { onOpenChange, term, groups, searching } = props
  const { root, popup } = useOverlayParts(props)
  const keysNote = useId()
  const input = useRef<HTMLInputElement>(null)
  const typed = term.trim() !== ''

  return (
    <BaseDialog.Root {...root}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="cromma-overlay-backdrop" />
        <BaseDialog.Viewport className="cromma-overlay-viewport cromma-command-viewport">
          <BaseDialog.Popup
            {...popup}
            aria-label={props['aria-label']}
            initialFocus={input}
            className="cromma-overlay-card cromma-command"
          >
            <CommandPaletteRoot
              term={term}
              onTermChange={props.onTermChange}
              groups={groups}
              onOpenChange={onOpenChange}
            >
              <div className="cromma-command-head">
                <span className="cromma-command-glass">
                  <SearchGlyph />
                </span>
                <span className="cromma-input">
                  <InputStack placeholder={props.placeholder}>
                    <Autocomplete.Input
                      ref={input}
                      aria-label={props['aria-label']}
                      aria-describedby={keysNote}
                      placeholder={props.placeholder}
                      enterKeyHint="go"
                      onKeyDown={openInTab}
                      className="cromma-input-control"
                    />
                  </InputStack>
                </span>
                <BaseDialog.Close render={<CloseButton />} />
              </div>
              <ScrollArea scrollRestoration className="cromma-command-list">
                <div className="cromma-command-results">
                  <Autocomplete.Status className="sr-only">
                    <SearchStatus searching={searching} found={resultCount(groups)} />
                  </Autocomplete.Status>
                  <Autocomplete.Empty>
                    {searching ? (
                      <Placeholders />
                    ) : (
                      <p className="cromma-command-empty">{typed ? props.empty : props.hint}</p>
                    )}
                  </Autocomplete.Empty>
                  <Autocomplete.List aria-busy={searching || undefined} className="cromma-command-groups">
                    {(group: CommandGroup) => (
                      <Autocomplete.Group key={group.key} items={group.items} className="cromma-command-group">
                        <Autocomplete.GroupLabel className="cromma-command-heading">
                          {group.label}
                        </Autocomplete.GroupLabel>
                        <Autocomplete.Collection>
                          {(item: CommandItem) => (
                            <Autocomplete.Item
                              key={item.key}
                              {...resultProps(item, onOpenChange)}
                              className="cromma-command-item"
                            >
                              {item.icon && (
                                <span aria-hidden="true" className="cromma-command-icon">
                                  {item.icon}
                                </span>
                              )}
                              <span className="cromma-command-words">
                                <span className="cromma-command-title">{item.title}</span>
                                {item.description && (
                                  <span className="cromma-command-description">{item.description}</span>
                                )}
                              </span>
                            </Autocomplete.Item>
                          )}
                        </Autocomplete.Collection>
                      </Autocomplete.Group>
                    )}
                  </Autocomplete.List>
                </div>
              </ScrollArea>
              <span id={keysNote} className="sr-only">
                {labels.paletteKeys}
              </span>
            </CommandPaletteRoot>
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}
