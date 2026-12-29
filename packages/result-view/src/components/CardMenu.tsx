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
import { Check, ChevronRight } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";
import { usePanelNavigation } from "./use_panel_navigation.ts";
import { PanelBack } from "./control_kit.tsx";
import { CardTrigger, type MenuEntry } from "./CardToolbar.tsx";
import { usePopupMotion } from "../theme/popup_motion.ts";
import { useEscapeLayer } from "../theme/dismiss.ts";

export type { MenuEntry } from "./CardToolbar.tsx";
/** A button that opens a list of actions, or of alternatives of which one is in effect. */
export function CardMenu({
  label,
  trigger,
  toolbar,
  className,
  title,
  entries,
  align = "start",
  triggerRef,
  disabled,
}: {
  label: string;
  trigger: ReactNode;
  toolbar?: string;
  className: string;
  title?: string;
  entries: readonly MenuEntry[];
  align?: "start" | "end";
  triggerRef?: React.Ref<HTMLButtonElement>;
  disabled?: boolean;
}) {
  const {
    open,
    changeOpen: setOpen,
    selected: panel,
    enter,
    back: goBack,
    returnKey: returnTo,
  } = usePanelNavigation(entries, disabled);

  const [active, setActive] = useState<number | null>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  // On back, let list navigation restore the originating row instead of the checked mode.
  const initial = entries.findIndex((entry) => (returnTo ? entry.key === returnTo : entry.checked));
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
    useRole(context, { role: open && panel ? "dialog" : "menu" }),
    useListNavigation(context, {
      enabled: !disabled && (!open || !panel),
      listRef: items,
      activeIndex: active,
      selectedIndex: initial >= 0 ? initial : null,
      onNavigate: setActive,
      loop: true,
    }),
  ]);
  const motion = usePopupMotion(context);
  if (!motion.visible && panel) enter(null);
  const detail = panel && "panel" in panel ? panel : null;
  const back = detail && (
    <PanelBack label={label} title={detail.popupLabel ?? label} onBack={goBack} />
  );
  useEscapeLayer("popup", open, refs.floating, (event) =>
    context.onOpenChange(false, event, "escape-key"),
  );
  return (
    <>
      <CardTrigger
        toolbar={toolbar}
        type="button"
        ref={reference}
        aria-disabled={disabled || undefined}
        aria-label={label}
        title={title}
        className={className}
        {...getReferenceProps()}
      >
        {trigger}
      </CardTrigger>
      {motion.visible && (
        <FloatingPortal
          root={elements.domReference?.closest<HTMLElement>('[role="dialog"]') ?? undefined}
        >
          <FloatingFocusManager disabled={!open} context={context} modal={false} restoreFocus>
            <div
              ref={refs.setFloating}
              tabIndex={-1}
              data-card-layer="popup"
              inert={!open}
              aria-hidden={!open || undefined}
              style={{ ...floatingStyles, ...motion.style }}
              className={`pa-popup-surface z-[60] overflow-y-auto outline-none ${detail ? `${detail.wide ? "w-[30rem]" : "w-64"} max-w-[calc(100vw-2rem)] p-2.5` : "flex min-w-44 max-w-72 flex-col p-1"}`}
              {...getFloatingProps({ "aria-label": detail?.popupLabel ?? detail?.label ?? label })}
            >
              {detail ? (
                typeof detail.panel === "function" ? (
                  detail.panel(() => setOpen(false), back)
                ) : (
                  <>
                    {back}
                    {detail.panel}
                  </>
                )
              ) : (
                entries.map((entry, index) => (
                  <button
                    key={entry.key}
                    data-action={entry.key}
                    title={entry.title}
                    data-divider={entry.divider || undefined}
                    aria-haspopup={"panel" in entry ? "dialog" : undefined}
                    ref={(node) => {
                      items.current[index] = node;
                    }}
                    type="button"
                    {...(entry.checked === undefined
                      ? { role: "menuitem" }
                      : { role: "menuitemradio", "aria-checked": entry.checked })}
                    disabled={entry.disabled}
                    tabIndex={active === index ? 0 : -1}
                    className="flex w-full shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 pointer-coarse:min-h-9 text-left text-primary text-xs outline-none hover:bg-trans-5 focus:bg-trans-5 disabled:cursor-default disabled:opacity-45 [&_svg]:size-3.5 [&_svg]:shrink-0"
                    {...getItemProps({
                      onClick: () => {
                        if ("panel" in entry) return enter(entry);
                        setOpen(false);
                        entry.onSelect();
                      },
                    })}
                  >
                    {entry.icon && <span className="text-secondary">{entry.icon}</span>}
                    <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                    {"panel" in entry && <ChevronRight className="size-3.5 text-tertiary" />}
                    {entry.checked && <Check aria-hidden="true" className="text-blue-base" />}
                  </button>
                ))
              )}
            </div>
          </FloatingFocusManager>
        </FloatingPortal>
      )}
    </>
  );
}
