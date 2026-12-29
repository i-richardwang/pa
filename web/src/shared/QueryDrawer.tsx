import { type QuerySheetProps, type QueryDrawerProps, usePanelNavigation } from "@pa/result-view";
import { ChevronLeftIcon, ChevronRightIcon, SlidersHorizontalIcon } from "lucide-react";
import { Sheet, IconButton } from "#/ui/index";

/** Editing a current value and picking it through the tool list share the same surface. */
export function QuerySheet({
  open,
  onOpenChange,
  title,
  children,
  back,
  onClosed,
}: QuerySheetProps & { back?: React.ReactNode; onClosed?: () => void }) {
  return (
    <Sheet
      edge="bottom"
      onClosed={onClosed}
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      back={back}
    >
      <div className="pa-query-drawer overflow-y-auto overscroll-contain px-4 pb-4" key={title}>
        {children}
      </div>
    </Sheet>
  );
}

function focusBack(button: HTMLButtonElement | null) {
  button?.focus({ preventScroll: true });
}

/** One drawer for the available tools and their editors. The sheet owns focus and dismissal. */
export function QueryDrawer({ entries, triggerRef, disabled }: QueryDrawerProps) {
  const {
    open,
    changeOpen: setOpen,
    selected: selectedEntry,
    enter,
    back,
    rowRef,
  } = usePanelNavigation(entries, disabled);
  const detail = selectedEntry && "panel" in selectedEntry ? selectedEntry : undefined;
  const close = () => setOpen(false);
  const label = "调整查询";
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="pa-workspace-action pa-adjust pa-focus"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-disabled={disabled || undefined}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontalIcon />
        <span>调整</span>
      </button>
      <QuerySheet
        open={open}
        onOpenChange={setOpen}
        onClosed={() => enter(null)}
        title={detail?.popupLabel ?? detail?.label ?? label}
        back={
          detail && (
            <IconButton
              ref={focusBack}
              label="返回调整查询"
              icon={<ChevronLeftIcon />}
              onClick={back}
            />
          )
        }
      >
        {detail ? (
          typeof detail.panel === "function" ? (
            detail.panel(close, false)
          ) : (
            detail.panel
          )
        ) : (
          <div>
            {entries.map((entry) => (
              <button
                key={entry.key}
                type="button"
                aria-label={entry.label}
                ref={rowRef(entry.key)}
                data-divider={entry.divider || undefined}
                disabled={entry.disabled}
                className="pa-focus flex min-h-12 w-full cursor-pointer items-center gap-3 rounded-xl px-2 text-body text-ink hover:bg-hover disabled:opacity-45 [&_svg]:size-[18px] [&_svg]:shrink-0"
                onClick={() => {
                  if ("panel" in entry) return enter(entry);
                  close();
                  entry.onSelect();
                }}
              >
                {entry.icon}
                <span className="shrink-0">{entry.label}</span>
                <span className="ml-auto truncate text-caption text-secondary tabular-nums">
                  {entry.summary}
                </span>
                {"panel" in entry && <ChevronRightIcon className="text-ink-3" />}
              </button>
            ))}
          </div>
        )}
      </QuerySheet>
    </>
  );
}
