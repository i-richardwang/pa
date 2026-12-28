import type { Tone } from './tone'

/**
 * A notice of a lasting state, set in the page where it applies, in every style: a title that
 * says the conclusion ("Sync is paused"), a line under it on why or what to do, and the way to
 * put it right (a Button) at its end. Its tone picks its mark and colour; the title says the
 * same in words.
 *
 * What a screen reader is told depends on how it came to be there, so the caller says it with
 * `role`. A notice that is simply part of the page, there when the page is read, takes none:
 * it is read in its place like the rest. One that appears in response to something gets a
 * live region: `alert` when what the reader did has not happened or must be dealt with now
 * (it is said at once, interrupting), `status` for news that can wait (said after what the
 * reader is hearing). A live region is announced when it appears with its words, and again
 * when they change.
 */
export interface AlertProps {
  /** How it stands: `info` unless given. */
  tone?: Tone | undefined
  /** The conclusion, in a few words. */
  title: React.ReactNode
  /** Why, or what to do, in a line under the title. */
  description?: React.ReactNode | undefined
  /** The way forward, at its end: a Button or two. */
  children?: React.ReactNode | undefined
  /** How it is announced as it appears: none unless given, as part of the page. */
  role?: 'alert' | 'status' | undefined
  /** Where it sits in a layout (a width, a margin), never how it looks. */
  className?: string | undefined
}

declare module './components' {
  interface Contract {
    Alert: AlertProps
  }
}
