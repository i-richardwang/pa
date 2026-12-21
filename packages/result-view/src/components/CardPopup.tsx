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
export const pill =
  "inline-flex items-center gap-1 rounded-full border border-trans-10 px-2 py-0.5 text-2xs text-secondary";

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
    useDismiss(context),
    useRole(context),
  ]);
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
