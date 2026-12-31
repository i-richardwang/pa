import { type FloatingContext, size } from "@floating-ui/react";

export const fitPopup = size({
  padding: 8,
  apply({ availableWidth, availableHeight, elements: { floating } }) {
    floating.style.setProperty("--pa-popup-width", `${Math.max(0, availableWidth)}px`);
    floating.style.setProperty("--pa-popup-height", `${Math.max(0, availableHeight)}px`);
  },
});

// The host owns the portal for the lifetime of the card, including display-mode changes.
export function popupFrame({ elements }: FloatingContext, editor: boolean) {
  const root =
    elements.domReference?.closest<HTMLElement>('[role="dialog"], [data-editor-frame]') ??
    undefined;
  return { root, inFrame: editor && !!root?.hasAttribute("data-editor-frame") };
}
