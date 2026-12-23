/** How long the page left behind may stay on screen while the next one loads. */
const HOLD_MS = 300;

/** Opens a page with its data when that is quick, otherwise with the page's own loading state. */
export async function readySoon(loads: readonly Promise<unknown>[]): Promise<void> {
  const loaded = Promise.all(loads);
  if (typeof window === "undefined") {
    await loaded;
    return;
  }
  await Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, HOLD_MS))]);
}
