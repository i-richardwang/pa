import type { ComponentType, ReactNode } from "react";
import { Fragment, useLayoutEffect, useState } from "react";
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
  useMergeRefs,
} from "@floating-ui/react";
import { TAB_STOPS } from "../theme/modal_surface.ts";
import { CardTrigger, type QuerySheetProps } from "./CardToolbar.tsx";
import { usePopupMotion, usePopupSession } from "../theme/popup_motion.ts";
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
  triggerRef,
  toolbar,
  sheet: Sheet,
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
  triggerRef?: React.Ref<HTMLButtonElement>;
  toolbar?: string;
  sheet?: ComponentType<QuerySheetProps>;
  disabled?: boolean;
  className: string;
  title?: string;
  /** Told when the trigger comes under the pointer or takes focus, and when it no longer does. */
  onPoint?: (over: boolean) => void;
}) {
  const [local, setLocal] = useState(false);
  if (disabled && local) setLocal(false);
  // Keep one trigger mounted across breakpoints. Only the active surface owns dismissal.
  const expanded = controlled ?? local;
  const open = !Sheet && expanded;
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
    useRole(context, { enabled: !Sheet }),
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
  const reference = useMergeRefs([refs.setReference, triggerRef]);
  const motion = usePopupMotion(context);
  const content = <Fragment key={usePopupSession(expanded)}>{children}</Fragment>;
  useEscapeLayer("popup", open, refs.floating, (event) =>
    context.onOpenChange(false, event, "escape-key"),
  );
  return (
    <>
      <CardTrigger
        toolbar={toolbar}
        type="button"
        // A pending edit closes its popup. Native disabled would prevent focus returning here.
        aria-disabled={disabled || undefined}
        ref={reference}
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
        {...(Sheet && { "aria-haspopup": "dialog", "aria-expanded": expanded })}
      >
        {trigger}
      </CardTrigger>
      {Sheet ? (
        <Sheet open={expanded} onOpenChange={onOpenChange ?? setLocal} title={label}>
          {content}
        </Sheet>
      ) : (
        motion.visible && (
          <FloatingPortal
            root={elements.domReference?.closest<HTMLElement>('[role="dialog"]') ?? undefined}
          >
            {/* A panel may replace the button that was just pressed; the keyboard stays in the popup. */}
            <FloatingFocusManager
              disabled={!open}
              context={context}
              modal={false}
              initialFocus={-1}
              restoreFocus
            >
              <div
                ref={refs.setFloating}
                data-card-layer="popup"
                inert={!open}
                aria-hidden={!open || undefined}
                style={{ ...floatingStyles, ...motion.style }}
                role="dialog"
                tabIndex={-1}
                aria-label={label}
                className={`pa-popup-surface z-[60] overflow-y-auto p-2.5 outline-none max-[420px]:w-[calc(100vw-2rem)] ${wide ? "w-[30rem]" : "w-64"}`}
                {...getFloatingProps()}
              >
                {content}
              </div>
            </FloatingFocusManager>
          </FloatingPortal>
        )
      )}
    </>
  );
}
