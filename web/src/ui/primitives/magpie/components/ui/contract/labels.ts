import { createContext, use } from 'react'

// The few words the primitives say for themselves: what a control with no name in view is
// called (a close button, a step to the next page), and what is said where the caller has
// nothing to say (Cancel, Save, how many rows are shown). They are English unless the app
// gives its own through UiProvider's `labels`; labels-zh.ts holds them in Chinese. Whatever
// names the app's own things is passed to the primitive by its caller, never kept here.
//
// `Labels` is every word any style says, in one dictionary, so an app sets its words once
// whichever style it installs: those the contract and every style say first, then those only
// some styles' own drawing says.

export interface Labels {
  // Said by the contract itself, or by every style.
  /** A button that closes what floats over the page. */
  close: string
  /** The landmark toasts are shown in, which F6 moves the keyboard's focus to. */
  notifications: string
  /** A button that empties a field or a choice. */
  clear: string
  /** The way out of a confirm, or of a dialog's form, that changes nothing. */
  cancel: string
  /** What the button copying a value is called, given the value's name. */
  copy: (what: string) => string
  /** A toast's title once a value has been copied, and when it could not be. */
  copied: string
  copyFailed: string
  /** The field a search is typed into, given what it searches. */
  searchFor: (what: string) => string
  /** What a search tells assistive technology: that it is searching, and how many it found, of which how many are listed. */
  searching: string
  found: (found: number, listed: number) => string
  /** What the row of steps between pages is called, and each step in it. */
  pagination: string
  previousPage: string
  nextPage: string
  /** What the choice of how many rows a page holds is called. */
  pageSize: string
  /** Which rows are shown out of how many. */
  rowsShown: (from: number, to: number, total: number) => string
  /** What a button's name gains while the work its press started is under way: "Save in progress". */
  inProgress: string
  /** What a number field is said to be: a text box a number is typed in, or stepped with the arrow keys. */
  numberField: string
  /** The steps beside a number field, up by one step and down by one. */
  increase: string
  decrease: string
  /** The button in a password field that shows what is typed while it is on. */
  showPassword: string
  /** The app's navigation, as a landmark, and as the panel a narrow window opens it in. */
  navigation: string
  /** The narrow window's button that opens the navigation's panel. */
  menu: string
  /** The link that skips past the navigation to the page. */
  skipToContent: string
  /** The sidebar's button, folding it and opening it again. */
  expandSidebar: string
  collapseSidebar: string
  /** What a card says in place of what it could not read, and the button that reads it again. */
  readFailed: string
  retry: string
  /** A form's one Save. */
  save: string
  /** A confirm's title, given the action it asks about. */
  confirm: (action: string) => string
  /** How a control showing its choice is read out: what it sets, then the choice. */
  named: (what: string, choice: string) => string
  /** How the command palette's keys are used, read with its field. */
  paletteKeys: string
  /** The row summing the others in a drawing's readout. */
  total: string
  /** The language these words are in, as `Intl` names it ("en-US"): a calendar writes its months and days in it. */
  locale: string
  /** The day a calendar's week begins on, 0 for Sunday to 6 for Saturday, as the language's calendars lay it out. */
  weekStart: number
  /** A calendar's columns, Sunday first, as short as a column is narrow. */
  weekdays: readonly [string, string, string, string, string, string, string]
  /** What a date picker shows while no day is chosen, and what its calendar is called. */
  pickDate: string
  /** The calendar's button that chooses today. */
  today: string
  /** The calendar's steps to the month before and the month after. */
  previousMonth: string
  nextMonth: string

  // Said by laper and laper2.
  /** Beside the key that takes the option a search has highlighted, where a list shows its keys. */
  choose: string
  /** The steps down to the level a tree's options are browsed at. */
  path: string
  /** The steps to the first page and the last. */
  firstPage: string
  lastPage: string
  /** The field the page's number is typed in. */
  pageNumber: string
  /** Beside the choice of how many rows a page holds. */
  perPage: string
  /** The word set before the rows shown out of how many ("Showing"); empty where the count says it alone, as Chinese's does. */
  showing: string
  /** How a ruler is read out while none of its steps is chosen. */
  noneChosen: string
  /** In the command palette's foot, after the key that opens the highlighted result, and after the key that closes it. */
  paletteSelect: string
  paletteClose: string

  // Said by every style but laper.
  /** The edge a panel is made wider or narrower by, the sidebar or a side panel, given the panel's name. */
  resizePanel: (panel: string) => string

  // Said by cromma and wren.
  /** One size in the choice of how many rows a page holds, where nothing beside it says what the number counts. */
  pageSizeOption: (size: number) => string

  // Said by wren alone.
  /** What the button to one page is called, given its number. */
  page: (page: number) => string
  /** What a step over several pages at once is called, back or on, given how many it skips. */
  previousPages: (pages: number) => string
  nextPages: (pages: number) => string
  /** The trail of places that leads to the page one is on, as a landmark. */
  breadcrumb: string
  /** Beside a form's Save while what is typed differs from what was saved, and the way back to what was saved. */
  unsavedChanges: string
  reset: string
  /** In the command palette's foot, beside the key that opens the highlighted result, and the keys that move the highlight. */
  paletteOpen: string
  paletteMove: string
  /** The calendar's steps to the year before and the year after. */
  previousYear: string
  nextYear: string
  /** What a place files are dropped on or chosen from says, where the app gives it no words of its own. */
  dropFiles: string
  /** What the button taking a file or a filter away is called, given what it takes away. */
  remove: (what: string) => string
  /** What a file's bar says is under way, given the file's name. */
  uploading: (file: string) => string
  /** Said after a filter that is kept but not applied. */
  filterOff: string
  /** How many of a filter's values are chosen, said after its name. */
  chosen: (values: number) => string
  /** The button that takes every filter off a list at once. */
  clearFilters: string
}

/** A count as English writes it, its thousands set apart (12,345). */
const count = new Intl.NumberFormat('en-US').format

export const ENGLISH: Labels = {
  close: 'Close',
  notifications: 'Notifications',
  clear: 'Clear',
  cancel: 'Cancel',
  copy: (what) => `Copy ${what}`,
  copied: 'Copied',
  copyFailed: 'Copy failed',
  searchFor: (what) => `Search ${what}`,
  searching: 'Searching',
  found: (found, listed) =>
    listed < found
      ? `${count(found)} results, the first ${count(listed)} shown`
      : `${count(found)} ${found === 1 ? 'result' : 'results'}`,
  pagination: 'Pagination',
  previousPage: 'Previous page',
  nextPage: 'Next page',
  pageSize: 'Rows per page',
  rowsShown: (from, to, total) => `${count(from)}-${count(to)} of ${count(total)}`,
  inProgress: 'in progress',
  numberField: 'Number field',
  increase: 'Increase',
  decrease: 'Decrease',
  showPassword: 'Show password',
  navigation: 'Navigation',
  menu: 'Menu',
  skipToContent: 'Skip to content',
  expandSidebar: 'Expand sidebar',
  collapseSidebar: 'Collapse sidebar',
  readFailed: "Couldn't load",
  retry: 'Try again',
  save: 'Save',
  confirm: (action) => `${action}?`,
  named: (what, choice) => `${what}: ${choice}`,
  paletteKeys: 'Arrow keys to choose, Enter to open, Cmd or Ctrl with Enter to open in a new tab',
  total: 'Total',
  locale: 'en-US',
  weekStart: 0,
  weekdays: ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'],
  pickDate: 'Pick a date',
  today: 'Today',
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  choose: 'Select',
  path: 'Path',
  firstPage: 'First page',
  lastPage: 'Last page',
  pageNumber: 'Page',
  perPage: 'Per page:',
  showing: 'Showing',
  noneChosen: 'None chosen',
  paletteSelect: 'to select',
  paletteClose: 'to close',
  resizePanel: (panel) => `Resize ${panel}`,
  page: (page) => `Page ${count(page)}`,
  previousPages: (pages) => `Previous ${count(pages)} pages`,
  nextPages: (pages) => `Next ${count(pages)} pages`,
  pageSizeOption: (size) => `${count(size)} / page`,
  breadcrumb: 'Breadcrumb',
  unsavedChanges: 'Unsaved changes',
  reset: 'Reset',
  paletteOpen: 'Open',
  paletteMove: 'Select',
  previousYear: 'Previous year',
  nextYear: 'Next year',
  dropFiles: 'Click or drag file to this area to upload',
  remove: (what) => `Remove ${what}`,
  uploading: (file) => `Uploading ${file}`,
  filterOff: 'off',
  chosen: (values) => `${count(values)} chosen`,
  clearFilters: 'Clear all',
}

/** The words in use, set by UiProvider. */
export const LABELS = createContext(ENGLISH)

export const useLabels = () => use(LABELS)
