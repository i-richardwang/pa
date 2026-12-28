export const foldText = (text: string) => text.normalize("NFKC").toLowerCase();

/** Whether any field contains the keyword, ignoring case; an empty keyword matches everything. */
export function matches(keyword: string, ...fields: (string | undefined)[]): boolean {
  const needle = foldText(keyword.trim());
  return !needle || fields.some((field) => field && foldText(field).includes(needle));
}

/** Keep the actual hit in view even when it is near the end of a long definition. */
export function matchExcerpt(keyword: string, value: string) {
  const term = foldText(keyword.trim());
  const at = foldText(value).indexOf(term);
  if (at < 0 || !term || value.length <= 42) return value;
  const start = Math.max(0, at - 10);
  const end = Math.min(value.length, Math.max(start + 40, at + term.length + 8));
  return (start ? "…" : "") + value.slice(start, end) + (end < value.length ? "…" : "");
}

export function matchedDescription(
  keyword: string,
  description: string | undefined,
  ...visible: (string | undefined)[]
) {
  return description && !matches(keyword, ...visible) && matches(keyword, description)
    ? matchExcerpt(keyword, description)
    : undefined;
}
