import { ArrowLeft, Check, ChevronDown, Search, X } from "lucide-react";
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { CardEditorSheet } from "./CardToolbar.tsx";
import { CardPopup } from "./CardPopup.tsx";

/** What the card is set to, one condition at a time: quiet text that answers a pointer. */
export const chip =
  "inline-flex min-h-7 pointer-coarse:min-h-9 max-w-full items-center gap-1 rounded-md px-1.5 @max-sm:px-1 text-xs text-secondary [&_svg]:size-3.5 [&_svg]:shrink-0";
export const chipButton = `${chip} cursor-pointer not-aria-disabled:enabled:hover:bg-trans-5 aria-expanded:bg-trans-5 disabled:cursor-default disabled:opacity-50 aria-disabled:cursor-wait aria-disabled:opacity-60 pa-focus`;
/** Marks a condition the reader can change; one that is only stated goes without. */
export const conditionFrame = "focus-within:bg-trans-5 hover:bg-trans-5";

export function PanelBack({
  label,
  title,
  onBack,
}: {
  label: string;
  title: string;
  onBack: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true });
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      aria-label={`返回${label}`}
      className="pa-focus mb-1 inline-flex min-h-7 w-fit cursor-pointer items-center gap-1 rounded-md px-1.5 text-secondary text-xs hover:bg-trans-5 pointer-coarse:min-h-9"
      onClick={onBack}
    >
      <ArrowLeft className="size-3.5" />
      {title}
    </button>
  );
}

export const QueryActionRef = createContext<React.RefObject<HTMLButtonElement | null> | undefined>(
  undefined,
);

export function ClearCondition({
  label,
  disabled,
  onClear,
}: {
  label: string;
  disabled?: boolean;
  onClear: () => void;
}) {
  const action = useContext(QueryActionRef);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={() => {
        action?.current?.focus({ preventScroll: true });
        onClear();
      }}
      className="pa-condition-clear pa-focus"
    >
      <X className="size-3" />
    </button>
  );
}

/** A short word about the text it stands beside. */
export const tag =
  "inline-flex h-[18px] max-w-full shrink-0 items-center rounded-sm bg-trans-5 px-1.5 text-2xs text-secondary";
export const pickerOptions = "pa-picker-options pa-fade-y space-y-0.5 overflow-y-auto";
export const pickerIcon =
  "pa-picker-icon grid size-5 shrink-0 cursor-pointer place-items-center rounded-sm hover:text-primary pa-focus";
export const menuItem =
  "pa-picker-item flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-primary hover:bg-trans-5 disabled:cursor-default disabled:opacity-45 pa-focus";
export const field =
  "pa-picker-field w-full min-w-0 rounded-md border border-trans-10 bg-surface-primary px-2 py-1.5 text-xs text-primary placeholder:text-tertiary pa-focus aria-invalid:border-negative";
export const primaryButton = "pa-action-key pa-focus";
export const quietButton =
  "pa-picker-action cursor-pointer rounded-full px-2 py-1 text-xs text-secondary enabled:hover:bg-trans-5 enabled:hover:text-primary disabled:cursor-default disabled:opacity-50 pa-focus";
/** An icon that opens a popup or a menu. */
export const iconTrigger = "pa-icon-key pa-focus";

type SearchProps = {
  "aria-label": string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder: string;
  className: string;
};

/** The standalone widget has no dependency on the console's component library. */
function WidgetSearch({
  "aria-label": label,
  value,
  onValueChange,
  placeholder,
  className,
}: SearchProps) {
  return (
    <div
      className={`flex h-6 w-full min-w-0 items-center gap-1.5 rounded-sm border border-trans-20 px-2 text-xs text-secondary pa-focus-within pointer-coarse:h-9 ${className}`}
    >
      <Search aria-hidden="true" className="size-3.5 shrink-0" />
      <input
        type="search"
        aria-label={label}
        enterKeyHint="search"
        placeholder={placeholder}
        value={value}
        className="min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-tertiary [&::-webkit-search-cancel-button]:appearance-none"
        onChange={(event) => onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !value || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onValueChange("");
        }}
      />
      <button
        type="button"
        aria-label="清空搜索"
        className="grid size-4 shrink-0 cursor-pointer place-items-center rounded-full hover:bg-trans-10 pa-focus disabled:invisible"
        disabled={!value}
        tabIndex={-1}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => onValueChange("")}
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

export const CardSearchInput = createContext<ComponentType<SearchProps>>(WidgetSearch);

/** A single search field for the card's popups and its table. */
export function SearchField({
  label,
  placeholder = label,
  value,
  onChange,
  className = "",
}: {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const Input = useContext(CardSearchInput);
  return (
    <Input
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onValueChange={onChange}
      className={`pa-card-search ${className}`}
    />
  );
}

/** Stands in for the rows of a list that has none to show, and says which kind of none it is. */
export function ListNote({ children }: { children: ReactNode }) {
  return <p className="pa-picker-note py-3 text-center text-2xs text-secondary">{children}</p>;
}

/** A chip that opens a popup: icon, what it controls, and the value it currently holds. */
export function ControlPopup({
  icon,
  label,
  hideLabel,
  value,
  compactValue,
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
  compactValue?: boolean;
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
  const Sheet = useContext(CardEditorSheet);
  const className = `${chipButton} min-w-0 text-left ${plain ? "" : conditionFrame}`;
  const title = plain && !value ? label : undefined;
  const trigger = (
    <>
      {icon}
      <span
        className={
          hideLabel === "narrow"
            ? "sr-only @sm:not-sr-only @sm:truncate"
            : hideLabel
              ? "sr-only"
              : "truncate"
        }
      >
        {label}
      </span>
      {value && (
        <span
          className={`pa-query-value wrap-anywhere py-1 tabular-nums ${compactValue ? "@max-sm:sr-only" : ""}`}
        >
          {value}
        </span>
      )}
      {!plain && (
        <ChevronDown aria-hidden="true" className="pa-query-chevron size-3! text-tertiary" />
      )}
    </>
  );
  return (
    <CardPopup
      sheet={Sheet}
      open={open && !disabled}
      onOpenChange={onOpenChange}
      disabled={disabled}
      wide={wide}
      className={className}
      label={popupLabel}
      title={title}
      trigger={trigger}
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
    <fieldset aria-label={label} className="pa-segmented flex w-fit min-w-0 max-w-full flex-wrap">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          title={option.title}
          onClick={() => onChange(option.value)}
          className="min-h-6 pointer-coarse:min-h-9 px-2 text-xs pa-focus"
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
    <div className="pa-picker-footer mt-2 flex items-center justify-between gap-2 border-trans-10 border-t pt-2">
      <span className="min-w-0 text-2xs text-secondary">{note}</span>
      <div className="flex shrink-0 items-center gap-1.5">{children}</div>
    </div>
  );
}
