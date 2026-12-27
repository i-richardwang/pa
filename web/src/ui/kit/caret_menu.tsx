import type { CSSProperties, ReactNode, Ref } from "react";
import { useLayoutEffect, useRef } from "react";
import { MenuSeparator } from "#/ui/primitives/magpie/components/ui/index";

/** A command menu driven by a text field. Arrows and Enter stay with the field. */
export function CaretMenu({
  ref,
  label,
  style,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  label: string;
  style: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      ref={ref}
      role="menu"
      aria-label={label}
      style={style}
      className="cromma-menu-positioner cromma-menu-surface cromma-menu-rows w-48 overflow-y-auto overscroll-contain"
    >
      {children}
    </div>
  );
}

export function CaretMenuItem({
  label,
  icon,
  active,
  divider,
  onHighlight,
  onPick,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  divider: boolean;
  onHighlight: () => void;
  onPick: () => void;
}) {
  const row = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const item = row.current;
    const menu = item?.parentElement;
    if (!active || !item || !menu) return;
    // Only scroll the menu. scrollIntoView can move the selection underneath it.
    const top = item.offsetTop - 8;
    const bottom = item.offsetTop + item.offsetHeight + 8;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight)
      menu.scrollTop = bottom - menu.clientHeight;
  }, [active]);
  return (
    <>
      {divider && <MenuSeparator />}
      <button
        ref={row}
        type="button"
        role="menuitem"
        className="cromma-menu-item"
        tabIndex={-1}
        data-highlighted={active ? "" : undefined}
        onMouseMove={active ? undefined : onHighlight}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onPick}
      >
        <span className="cromma-menu-icon">{icon}</span>
        {label}
      </button>
    </>
  );
}
