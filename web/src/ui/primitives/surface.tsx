import type * as React from "react";
import { MenuGroup, MenuSeparator } from "./magpie/components/ui/index";

export const POPUP_SURFACE =
  "flex flex-col overflow-hidden rounded-2xl bg-raised text-caption text-ink shadow-popover-glow focus:outline-hidden";

export const POPUP_MOTION =
  "transition-opacity duration-(--duration-fast) ease-standard data-ending-style:opacity-0 data-starting-style:opacity-0";

export const POPUP_WIDTH = {
  "x-small": "w-45",
  small: "w-50",
  medium: "w-60",
  large: "w-90",
  flexible: "w-max min-w-50 max-w-190",
} as const;

export type PopupWidth = keyof typeof POPUP_WIDTH;

/** 无标题的操作组沿用菜单行间距，首组不需要分隔线。 */
export function PopupSection({
  label,
  children,
}: {
  label?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className="contents [&:first-child>.cromma-menu-separator]:hidden"
      data-slot="popup-section"
    >
      <MenuSeparator />
      {label ? (
        <MenuGroup label={<span data-slot="popup-group-label">{label}</span>}>{children}</MenuGroup>
      ) : (
        children
      )}
    </div>
  );
}
