export type KeyTarget = {
  closest(selector: string): KeyTarget | null;
  isContentEditable?: boolean;
};

type AnyTarget = EventTarget | KeyTarget | null;

function asKeyTarget(target: AnyTarget): KeyTarget | null {
  return target && typeof (target as KeyTarget).closest === "function"
    ? (target as KeyTarget)
    : null;
}

export function isEditableTarget(target: AnyTarget): boolean {
  const node = asKeyTarget(target);
  return (
    node !== null &&
    (node.closest("input, textarea, select, [contenteditable]") !== null ||
      node.isContentEditable === true)
  );
}

export function hasPrimaryModifier(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return event.metaKey || event.ctrlKey;
}
