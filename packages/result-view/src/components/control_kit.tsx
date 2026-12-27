import { Check, X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { CardPopup } from "./CardPopup.tsx";

/** What the card is set to, one condition at a time: quiet text that answers a pointer. */
export const chip =
  "inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full px-2.5 text-xs text-secondary [&_svg]:size-3.5 [&_svg]:shrink-0";
export const chipButton = `${chip} cursor-pointer not-aria-disabled:enabled:hover:bg-trans-5 aria-expanded:bg-trans-5 disabled:cursor-default disabled:opacity-50 aria-disabled:cursor-wait aria-disabled:opacity-60 pa-focus`;
/** Marks a condition the reader can change; one that is only stated goes without. */
export const conditionFrame =
  "border border-trans-10 bg-surface-control not-aria-disabled:hover:border-trans-15";

export function ClearCondition({
  label,
  disabled,
  onClear,
}: {
  label: string;
  disabled?: boolean;
  onClear: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={onClear}
      className="mr-1 grid size-5 shrink-0 cursor-pointer place-items-center rounded-md text-tertiary hover:bg-trans-5 hover:text-primary disabled:cursor-default disabled:opacity-50 pa-focus"
    >
      <X className="size-3" />
    </button>
  );
}

/** A short word about the text it stands beside. */
export const tag =
  "inline-flex h-[18px] max-w-full shrink-0 items-center rounded-sm bg-trans-5 px-1.5 text-2xs text-secondary";
export const menuItem =
  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-primary hover:bg-trans-5 disabled:cursor-default disabled:opacity-45 pa-focus";
export const field =
  "w-full min-w-0 rounded-md border border-trans-10 bg-surface-primary px-2 py-1.5 text-xs text-primary placeholder:text-tertiary pa-focus aria-invalid:border-negative";
export const primaryButton =
  "cursor-pointer rounded-md bg-surface-inverse px-2.5 py-1 font-book text-2xs text-inverse transition-opacity enabled:hover:opacity-85 disabled:cursor-default disabled:bg-trans-5 disabled:text-trans-25 pa-focus";
export const quietButton =
  "cursor-pointer rounded-md px-1.5 py-1 text-2xs text-secondary hover:text-primary disabled:cursor-default disabled:opacity-50 pa-focus";
/** An icon that opens a popup or a menu. */
export const iconTrigger =
  "grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-secondary hover:bg-trans-5 hover:text-primary aria-expanded:bg-trans-5 pa-focus [&_svg]:size-4";

/** The one search box of a card's popups and stages. */
export function SearchField({
  label,
  placeholder = `${label}…`,
  value,
  onChange,
  className = field,
}: {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`${className} [&::-webkit-search-cancel-button]:appearance-none`}
    />
  );
}

/** Stands in for the rows of a list that has none to show, and says which kind of none it is. */
export function ListNote({ children }: { children: ReactNode }) {
  return <p className="py-3 text-center text-2xs text-secondary">{children}</p>;
}

/** A chip that opens a popup: icon, what it controls, and the value it currently holds. */
export function ControlPopup({
  icon,
  label,
  hideLabel,
  value,
  popupLabel,
  open,
  onOpenChange,
  disabled,
  wide,
  plain = false,
  children,
}: {
  icon?: ReactNode;
  label: string;
  /** The value speaks for itself: the label is left to screen readers, always or where room is short. */
  hideLabel?: boolean | "narrow";
  value?: string;
  popupLabel: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  wide?: boolean;
  /** Without the frame of a condition: what it opens sets none yet, or stands in a frame already. */
  plain?: boolean;
  children: ReactNode;
}) {
  // A chip disabled with its popup open closes it for good, not just until it is enabled again.
  const close = useRef(onOpenChange);
  close.current = onOpenChange;
  useEffect(() => {
    if (open && disabled) close.current(false);
  }, [open, disabled]);
  return (
    <CardPopup
      open={open && !disabled}
      onOpenChange={onOpenChange}
      disabled={disabled}
      wide={wide}
      className={`${chipButton} min-w-0 text-left ${plain ? "" : conditionFrame}`}
      label={popupLabel}
      trigger={
        <>
          {icon}
          <span
            className={
              hideLabel === "narrow"
                ? "sr-only @3xl:not-sr-only @3xl:truncate"
                : hideLabel
                  ? "sr-only"
                  : "truncate"
            }
          >
            {label}
          </span>
          {value && <span className="wrap-anywhere py-1 text-primary tabular-nums">{value}</span>}
        </>
      }
    >
      {children}
    </CardPopup>
  );
}

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string; title?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset aria-label={label} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          title={option.title}
          onClick={() => onChange(option.value)}
          className="cursor-pointer rounded-md px-2 py-1 text-secondary text-xs hover:text-primary aria-pressed:bg-trans-5 aria-pressed:font-book aria-pressed:text-primary pa-focus"
        >
          {option.label}
        </button>
      ))}
    </fieldset>
  );
}

function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`grid size-3.5 shrink-0 place-items-center rounded-xs border ${
        checked
          ? "border-interactive-base bg-interactive-base text-on-interactive"
          : "border-trans-20"
      }`}
    >
      {checked && <Check className="size-2.5" />}
    </span>
  );
}

/** One row of a multi-select list. */
export function CheckRow({
  checked,
  disabled,
  title,
  onToggle,
  note,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  title?: string;
  onToggle: () => void;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      disabled={disabled}
      title={title}
      onClick={onToggle}
      className={`${menuItem} justify-start`}
    >
      <CheckBox checked={checked} />
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <span className="min-w-0 truncate">{children}</span>
        {note && <span className="shrink-0 text-2xs text-tertiary">{note}</span>}
      </span>
    </button>
  );
}

export function PopupFooter({ note, children }: { note?: ReactNode; children: ReactNode }) {
  return (
    <div className="mt-2 flex items-center justify-between gap-2 border-trans-10 border-t pt-2">
      <span className="min-w-0 text-2xs text-secondary">{note}</span>
      <div className="flex shrink-0 items-center gap-1.5">{children}</div>
    </div>
  );
}
