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

const POPUP_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

// 移动端右栏本身带 dialog 角色，closest 命中 asideRoot 时仍应由右栏响应 Esc。
export function escapeClaimsAside(
  event: { key: string; target: AnyTarget },
  asideRoot: KeyTarget | null,
): boolean {
  if (event.key !== "Escape" || isEditableTarget(event.target)) return false;
  const popup = asKeyTarget(event.target)?.closest(POPUP_SELECTOR) ?? null;
  return popup === null || popup === asideRoot;
}

type NavigatorWithUAData = Navigator & {
  userAgentData?: { platform?: string };
};

export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const nav = navigator as NavigatorWithUAData;
  const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function hasPrimaryModifier(event: { metaKey: boolean; ctrlKey: boolean }): boolean {
  return event.metaKey || event.ctrlKey;
}

export function primaryModifierLabel(): "⌘" | "Ctrl" {
  if (typeof window === "undefined") return "Ctrl";
  return isMacPlatform() ? "⌘" : "Ctrl";
}
