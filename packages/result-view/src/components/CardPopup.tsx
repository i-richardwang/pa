import { ArrowLeft } from "lucide-react";
import type { ComponentType, ReactNode } from "react";
import { createPortal } from "react-dom";
import { createContext, useContext, Fragment, useLayoutEffect, useRef, useState } from "react";
import {
  autoUpdate,
  flip,
  FloatingFocusManager,
  FloatingPortal,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
  useMergeRefs,
} from "@floating-ui/react";
import { TAB_STOPS } from "../theme/modal_surface.ts";
import { usePageEditor, CardTrigger, type QuerySheetProps } from "./CardToolbar.tsx";
import { usePopupMotion, usePopupSession } from "../theme/popup_motion.ts";
import { fitPopup, popupFrame } from "./popup_frame.ts";
import { useEscapeLayer } from "../theme/dismiss.ts";

/** The margin of a phone page and of an embedded card, whose width a popup there takes up. */
const GUTTER = 16;

// A sheet lends its header to the active step. Popups render the same step in place.
export const PanelBackSlot = createContext<HTMLElement | null | undefined>(undefined);

export function PanelBack({
  label,
  title,
  onBack,
  focus = true,
}: {
  label: string;
  title: string;
  onBack: () => void;
  focus?: boolean;
}) {
  const slot = useContext(PanelBackSlot);
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (focus && slot !== null) ref.current?.focus();
  }, [focus, slot]);
  const button = (
    <button
      ref={ref}
      type="button"
      aria-label={`返回${label}`}
      aria-description={title}
      className="pa-panel-back pa-focus mb-1 inline-flex min-h-7 w-fit cursor-pointer items-center gap-1 rounded-md px-1.5 text-secondary text-xs hover:bg-trans-5 pointer-coarse:min-h-9"
      onClick={onBack}
    >
      <ArrowLeft className="size-3.5" />
      {title}
    </button>
  );
  return slot === undefined ? button : slot && createPortal(button, slot);
}

export function CardPopup({
  children,
  label,
  heading = label,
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
  children: ReactNode | ((navigation?: ReactNode) => ReactNode);
  label: string;
  heading?: string;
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
  const requested = controlled ?? local;
  const changeOpen = onOpenChange ?? setLocal;
  const expanded = !disabled && requested;
  // End the session at its owner so re-enabling the trigger cannot revive a stale draft.
  useLayoutEffect(() => {
    if (disabled && requested) changeOpen(false);
  }, [disabled, requested, changeOpen]);
  usePageEditor(expanded);
  const open = !Sheet && expanded;
  const { refs, context, floatingStyles, elements } = useFloating<HTMLButtonElement>({
    open,
    onOpenChange: changeOpen,
    strategy: "fixed",
    placement: "bottom-start",
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: GUTTER }), fitPopup],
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
  const { root, inFrame } = popupFrame(context, true);
  const motion = usePopupMotion(context);
  const back = inFrame ? (
    <PanelBack
      focus={false}
      label="分析结果"
      title={heading}
      onBack={() => context.onOpenChange(false)}
    />
  ) : undefined;
  const content = (
    <Fragment key={usePopupSession(expanded)}>
      {typeof children === "function" ? (
        children(back)
      ) : (
        <>
          {back}
          {children}
        </>
      )}
    </Fragment>
  );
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
        <Sheet open={expanded} onOpenChange={changeOpen} title={label}>
          {content}
        </Sheet>
      ) : (
        motion.visible && (
          <FloatingPortal root={root}>
            {/* A panel may replace the button that was just pressed; the keyboard stays in the popup. */}
            <FloatingFocusManager
              disabled={!open}
              context={context}
              modal={inFrame}
              initialFocus={-1}
              restoreFocus
            >
              <div
                ref={refs.setFloating}
                data-card-layer="popup"
                inert={!open}
                aria-hidden={!open || undefined}
                style={
                  inFrame
                    ? undefined
                    : {
                        ...floatingStyles,
                        ...motion.style,
                        maxHeight: "var(--pa-popup-height)",
                        maxWidth: "var(--pa-popup-width)",
                      }
                }
                role="dialog"
                tabIndex={-1}
                aria-label={label}
                className={
                  inFrame
                    ? "pa-editor-scroll pa-frame-editor"
                    : `pa-editor-scroll pa-popup-surface z-[60] p-2.5 outline-none max-[420px]:w-[calc(100vw-2rem)] ${wide ? "w-[30rem]" : "w-64"}`
                }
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
