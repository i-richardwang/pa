export function readerError(reason: unknown, fallback: string) {
  const text = reason instanceof Error ? reason.message : reason;
  return typeof text === "string" && /\p{Script=Han}/u.test(text) && !/<[a-z!/]/i.test(text)
    ? text
    : fallback;
}
