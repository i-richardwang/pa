import type { ReactNode } from "react";
import { useLayoutEffect, useState } from "react";
import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  size,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from "@floating-ui/react";
import { TAB_STOPS } from "../theme/modal_surface.ts";
import { useEscapeLayer } from "../theme/dismiss.ts";

/** The margin of a phone page and of an embedded card, whose width a popup there takes up. */
const GUTTER = 16;

export function CardPopup({
  children,
  label,
  wide = false,
  open: controlled,
  onOpenChange,
  trigger,
  disabled,
  className,
  title,
  onPoint,
}: {
  children: ReactNode;
  label: string;
  wide?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: ReactNode;
  disabled?: boolean;
  className: string;
  title?: string;
  /** Told when the trigger comes under the pointer or takes focus, and when it no longer does. */
  onPoint?: (over: boolean) => void;
}) {
  const [local, setLocal] = useState(false);
  if (disabled && local) setLocal(false);
  const open = controlled ?? local;
  const { refs, context, floatingStyles, elements } = useFloating<HTMLButtonElement>({
    open,
    onOpenChange: onOpenChange ?? setLocal,
    strategy: "fixed",
    placement: "bottom-start",
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: GUTTER }),
      size({
        padding: 8,
        apply({ availableWidth, availableHeight, elements }) {
          Object.assign(elements.floating.style, {
            maxWidth: `${Math.max(0, availableWidth)}px`,
            maxHeight: `${Math.max(0, availableHeight)}px`,
          });
        },
      }),
    ],
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    useClick(context, { enabled: !disabled }),
    useDismiss(context, { escapeKey: false }),
    useRole(context),
  ]);
  // Floating UI 默认在下一帧聚焦首项，可能覆盖读者刚选中的另一项。
  useLayoutEffect(() => {
    const panel = elements.floating;
    if (!open || !panel || panel.contains(panel.ownerDocument.activeElement)) return;
    const first = Array.from(panel.querySelectorAll<HTMLElement>(TAB_STOPS)).find(
      (item) => item.tabIndex >= 0 && item.getClientRects().length && !item.closest("[inert]"),
    );
    (first ?? panel).focus({ preventScroll: true });
  }, [open, elements.floating]);
  useEscapeLayer("popup", open, refs.floating, (event) =>
    context.onOpenChange(false, event, "escape-key"),
  );
  return (
    <>
      <button
        type="button"
        // A pending edit closes its popup. Native disabled would prevent focus returning here.
        aria-disabled={disabled || undefined}
        ref={refs.setReference}
        title={title}
        aria-label={title}
        className={className}
        {...getReferenceProps(
          onPoint && {
            onFocus: () => onPoint(true),
            onBlur: () => onPoint(false),
            onMouseEnter: () => onPoint(true),
            onMouseLeave: () => onPoint(false),
          },
        )}
      >
        {trigger}
      </button>
      {open && (
        <FloatingPortal
          root={elements.domReference?.closest<HTMLElement>('[role="dialog"]') ?? undefined}
        >
          {/* A panel may replace the button that was just pressed; the keyboard stays in the popup. */}
          <FloatingFocusManager context={context} modal={false} initialFocus={-1} restoreFocus>
            <div
              ref={refs.setFloating}
              data-card-layer="popup"
              style={floatingStyles}
              role="dialog"
              tabIndex={-1}
              aria-label={label}
              className={`pa-popup-surface z-[60] overflow-y-auto p-2.5 outline-none max-[420px]:w-[calc(100vw-2rem)] ${wide ? "w-[30rem]" : "w-64"}`}
              {...getFloatingProps()}
            >
              {children}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}
