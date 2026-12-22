import { Check, ChevronDown } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { CardPopup } from "./CardPopup.tsx";

/** The one pill every card control and governance mark is drawn as. */
export const pill =
  "inline-flex h-6 max-w-full items-center gap-1 rounded-full border border-trans-10 px-2 text-2xs text-secondary [&_svg]:size-3 [&_svg]:shrink-0";
export const pillButton = `${pill} cursor-pointer enabled:hover:bg-trans-5 disabled:cursor-default disabled:opacity-50 pa-focus`;
export const menuItem =
  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-primary hover:bg-trans-5 disabled:cursor-default disabled:opacity-45 pa-focus";
export const field =
  "w-full min-w-0 rounded-md border border-trans-10 bg-surface-primary px-2 py-1.5 text-xs text-primary placeholder:text-tertiary pa-focus aria-invalid:border-negative";
export const primaryButton =
  "cursor-pointer rounded-md bg-interactive-base px-2.5 py-1 font-book text-2xs text-surface-primary disabled:cursor-default disabled:opacity-50 pa-focus";
export const quietButton =
  "cursor-pointer rounded-md px-1.5 py-1 text-2xs text-secondary hover:text-primary disabled:cursor-default disabled:opacity-50 pa-focus";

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
      className={className}
    />
  );
}

/** A pill that opens a popup: icon, what it controls, and the value it currently holds. */
export function ControlPopup({
  icon,
  label,
  value,
  popupLabel,
  open,
  onOpenChange,
  disabled,
  wide,
  children,
}: {
  icon?: ReactNode;
  label: string;
  value?: string;
  popupLabel: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  // A pill disabled with its popup open closes it for good, not just until it is enabled again.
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
      className={pillButton}
      label={popupLabel}
      trigger={
        <>
          {icon}
          <span>{label}</span>
          {value && <span className="truncate text-primary tabular-nums">{value}</span>}
          <ChevronDown className={`transition-transform ${open ? "rotate-180" : ""}`} />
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
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset aria-label={label} className="m-0 flex min-w-0 flex-wrap gap-1 border-0 p-0">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className="cursor-pointer rounded-md border border-trans-10 px-2 py-1 text-2xs text-secondary hover:bg-trans-5 aria-pressed:border-trans-20 aria-pressed:bg-surface-secondary aria-pressed:font-book aria-pressed:text-primary pa-focus"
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
          ? "border-interactive-base bg-interactive-base text-surface-primary"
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
  onToggle,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={checked}
      disabled={disabled}
      onClick={onToggle}
      className={`${menuItem} justify-start`}
    >
      <CheckBox checked={checked} />
      <span className="min-w-0 flex-1 truncate">{children}</span>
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
