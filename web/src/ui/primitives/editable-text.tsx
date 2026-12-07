import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";

const VARIANT = {
  inline:
    "cursor-pointer rounded-sm border border-transparent p-1 focus:cursor-text hover:border-trans-10 focus-within:border-trans-10 disabled:cursor-default disabled:hover:border-transparent",
  bare: "p-0 pb-1 placeholder:text-tertiary disabled:cursor-default",
} as const;

export function EditableText({
  value,
  onValueChange,
  className,
  optional = false,
  variant = "inline",
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  optional?: boolean;
  variant?: keyof typeof VARIANT;
}): React.ReactElement {
  const [draft, setDraft] = useState(value);
  const revert = useRef(false);
  useEffect(() => setDraft(value), [value]);

  function commit() {
    if (revert.current) {
      revert.current = false;
      setDraft(value);
      return;
    }
    const next = draft.trim();
    if (!next && !optional) return setDraft(value);
    if (next !== value) onValueChange(next);
  }

  return (
    <input
      className={cn(
        "w-full bg-transparent font-[inherit] text-[length:inherit] leading-[inherit] outline-none transition-colors duration-150",
        VARIANT[variant],
        className,
      )}
      data-slot="editable-text"
      onBlur={commit}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          event.currentTarget.blur();
        }
        if (event.key === "Escape") {
          event.stopPropagation();
          revert.current = true;
          event.currentTarget.blur();
        }
      }}
      type="text"
      value={draft}
      {...props}
    />
  );
}
