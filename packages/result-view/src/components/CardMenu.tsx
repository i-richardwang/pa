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
  useListNavigation,
  useMergeRefs,
  useRole,
} from "@floating-ui/react";
import { Check } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { useEscapeLayer } from "../theme/dismiss.ts";

export interface MenuEntry {
  key: string;
  label: string;
  icon?: ReactNode;
  /** Set where the entries are alternatives: whether this is the one in effect. */
  checked?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}
/** A button that opens a list of actions, or of alternatives of which one is in effect. */
export function CardMenu({
  label,
  trigger,
  className,
  title,
  entries,
  align = "start",
  triggerRef,
  disabled,
}: {
  label: string;
  trigger: ReactNode;
  className: string;
  title?: string;
  entries: readonly MenuEntry[];
  align?: "start" | "end";
  triggerRef?: React.Ref<HTMLButtonElement>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (disabled && open) setOpen(false);

  const [active, setActive] = useState<number | null>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const checked = entries.findIndex((entry) => entry.checked);
  const { refs, context, floatingStyles, elements } = useFloating<HTMLButtonElement>({
    open,
    onOpenChange: setOpen,
    strategy: "fixed",
    placement: `bottom-${align}`,
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(4),
      flip({ padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableHeight, elements }) {
          elements.floating.style.maxHeight = `${Math.max(0, availableHeight)}px`;
        },
      }),
    ],
  });
  const reference = useMergeRefs([refs.setReference, triggerRef]);
  const { getReferenceProps, getFloatingProps, getItemProps } = useInteractions([
    useClick(context, { enabled: !disabled }),
    useDismiss(context, { escapeKey: false }),
    useRole(context, { role: "menu" }),
    useListNavigation(context, {
      listRef: items,
      activeIndex: active,
      selectedIndex: checked >= 0 ? checked : null,
      onNavigate: setActive,
      loop: true,
    }),
  ]);
  useEscapeLayer("popup", open, refs.floating, (event) =>
    context.onOpenChange(false, event, "escape-key"),
  );
  return (
    <>
      <button
        type="button"
        ref={reference}
        disabled={disabled}
        aria-label={label}
        title={title}
        className={className}
        {...getReferenceProps()}
      >
        {trigger}
      </button>
      {open && (
        <FloatingPortal
          root={elements.domReference?.closest<HTMLElement>('[role="dialog"]') ?? undefined}
        >
          <FloatingFocusManager context={context} modal={false} restoreFocus>
            <div
              ref={refs.setFloating}
              tabIndex={-1}
              data-card-layer="popup"
              style={floatingStyles}
              className="pa-popup-surface z-[60] overflow-y-auto outline-none flex min-w-44 max-w-72 flex-col p-1"
              {...getFloatingProps({ "aria-label": label })}
            >
              {entries.map((entry, index) => (
                <button
                  key={entry.key}
                  data-action={entry.key}
                  ref={(node) => {
                    items.current[index] = node;
                  }}
                  type="button"
                  {...(entry.checked === undefined
                    ? { role: "menuitem" }
                    : { role: "menuitemradio", "aria-checked": entry.checked })}
                  disabled={entry.disabled}
                  tabIndex={active === index ? 0 : -1}
                  className="flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-primary text-xs outline-none hover:bg-trans-5 focus:bg-trans-5 disabled:cursor-default disabled:opacity-45 [&_svg]:size-3.5 [&_svg]:shrink-0"
                  {...getItemProps({
                    onClick: () => {
                      setOpen(false);
                      entry.onSelect();
                    },
                  })}
                >
                  {entry.icon && <span className="text-secondary">{entry.icon}</span>}
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  {entry.checked && <Check aria-hidden="true" className="text-blue-base" />}
                </button>
              ))}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}
