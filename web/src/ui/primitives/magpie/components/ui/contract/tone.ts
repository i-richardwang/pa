/**
 * How something stands, in the one vocabulary every component that shows a state reads (a
 * Tag, a Status, an Alert): `neutral` for nothing to report (off, idle, a draft), `info` for
 * news that asks nothing, `success` for something done or healthy, `warning` for something to
 * keep an eye on, and `danger` for what is wrong or failed, the contract's word for it, as a
 * toast's and a button's are. Each style picks the colour and mark for each; none of them is
 * told by colour alone, since what goes with the colour (the words, or a name for a mark that
 * stands alone) says the same.
 */
export type Tone = (typeof TONES)[number]

/** Every tone, from nothing to report to what is wrong. */
export const TONES = ['neutral', 'info', 'success', 'warning', 'danger'] as const
