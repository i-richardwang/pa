// What the contract keeps in the browser's storage for the next visit: the colour scheme, the
// sidebar, a side panel's width, the style. Storage may refuse to be read or written (a private
// window, the site's data blocked), and a page then goes on with what it holds while it is open.

/** The value kept under `key`; `null` where none is, or storage refuses to be read. */
export function kept(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Keeps `value` under `key` for the next visit, or forgets it (`null`). Says whether storage took it. */
export function keep(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}
