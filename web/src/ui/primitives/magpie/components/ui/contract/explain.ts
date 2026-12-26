import { createContext, use } from 'react'

// How a failure is worded for whoever uses the app is the app's to say: it knows which errors
// it wrote for them, and which are faults of its own that are only for its log. What reports a
// failure (a form beside its Save, a press in a toast) asks through this, and where the app has
// no words for one says only what was being done. Set by UiProvider's `explain`.

/** A failure's words, as whoever uses the app would put them; nothing for an error it cannot explain. */
export type Explain = (error: unknown) => string | undefined

export const UNEXPLAINED: Explain = () => undefined

/** How failures are explained, set by UiProvider. */
export const EXPLAIN = createContext(UNEXPLAINED)

export const useExplain = () => use(EXPLAIN)
