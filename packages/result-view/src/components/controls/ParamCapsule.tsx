import type { ParamDef } from "@pa/kernel/protocol";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { type ParsedInput, paramPlaceholder, parseParamText } from "../../compiler/crystal_live.ts";
import { useEscapeLayer } from "../../theme/dismiss.ts";
import { chip, chipButton, conditionFrame } from "../control_kit.tsx";

function displayParam(value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.join("、") : "整体";
  if (value === undefined || value === null) return "未设置";
  return String(value);
}

/** A scalar parameter edited in place: the chip turns into its own one-line form. */
export function ParamCapsule({
  def,
  value,
  disabled,
  onSubmit,
}: {
  def: ParamDef;
  value: unknown;
  disabled?: boolean;
  onSubmit?: (value: unknown) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const hintId = useId();
  const chipRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  if (editing && disabled) setEditing(false);
  const active = editing && onSubmit !== undefined && !disabled;
  // The chip and its form replace each other, so focus is handed from the one to the other.
  const cancelled = useRef(false);
  useEffect(() => {
    if (active) inputRef.current?.focus();
    else if (cancelled.current) chipRef.current?.focus();
    cancelled.current = false;
  }, [active]);
  const cancel = () => {
    cancelled.current = true;
    setEditing(false);
  };
  useEscapeLayer("inline", active, formRef, cancel);
  const shown = displayParam(value);
  if (!active)
    return (
      <button
        ref={chipRef}
        type="button"
        disabled={!onSubmit || disabled}
        onClick={() => {
          setDraft(Array.isArray(value) ? value.join(", ") : value == null ? "" : String(value));
          setHint(null);
          setEditing(true);
        }}
        className={onSubmit ? `${chipButton} ${conditionFrame}` : chipButton}
      >
        <span>{def.title}</span> <span className="text-primary tabular-nums">{shown}</span>
      </button>
    );
  return (
    <form
      ref={formRef}
      data-card-layer="inline"
      className={`${chip} h-auto min-h-7 flex-wrap bg-trans-5`}
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const parsed: ParsedInput<unknown> = parseParamText(def, draft);
        if (!parsed.ok) {
          setHint(parsed.hint);
          return;
        }
        setEditing(false);
        onSubmit(parsed.value);
      }}
    >
      <span>{def.title}</span>
      <input
        ref={inputRef}
        aria-label={def.title}
        aria-invalid={hint !== null}
        aria-describedby={hint ? hintId : undefined}
        value={draft}
        placeholder={paramPlaceholder(def)}
        onChange={(event) => {
          setDraft(event.target.value);
          setHint(null);
        }}
        className="w-28 bg-transparent text-primary outline-none placeholder:text-tertiary"
      />
      <button type="submit" className="cursor-pointer font-book text-interactive-base pa-focus">
        应用
      </button>
      <button type="button" onClick={cancel} className="cursor-pointer text-secondary pa-focus">
        取消
      </button>
      {hint && (
        <span id={hintId} role="alert" className="basis-full text-negative">
          {hint}
        </span>
      )}
    </form>
  );
}
