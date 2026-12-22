import type { ReactNode } from "react";
import { useState } from "react";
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
import { useEscapeLayer } from "../theme/dismiss.ts";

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
}) {
  const [local, setLocal] = useState(false);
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
      shift({ padding: 8 }),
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
    useClick(context),
    useDismiss(context, { escapeKey: false }),
    useRole(context),
  ]);
  useEscapeLayer("popup", open, refs.floating, (event) =>
    context.onOpenChange(false, event, "escape-key"),
  );
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        ref={refs.setReference}
        title={title}
        aria-label={title}
        className={className}
        {...getReferenceProps()}
      >
        {trigger}
      </button>
      {open && (
        <FloatingPortal
          root={elements.domReference?.closest<HTMLElement>('[role="dialog"]') ?? undefined}
        >
          <FloatingFocusManager context={context} modal={false}>
            <div
              ref={refs.setFloating}
              data-card-layer="popup"
              style={floatingStyles}
              role="dialog"
              aria-label={label}
              className={`pa-popup-surface z-[60] overflow-y-auto p-2.5 outline-none ${wide ? "w-[30rem]" : "w-64"}`}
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
