import type { ReactElement, ReactNode } from "react";
import { Hint } from "#/ui/primitives/hint";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { RadioField } from "#/ui/primitives/radio";

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  /** What choosing it leads to, where the label alone does not say. */
  description?: string;
}

/** Keep every consequence visible, including when custom settings match neither preset. */
export function ChoiceCards<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  compact,
}: {
  label: string;
  value: T | undefined;
  options: readonly ChoiceOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  compact?: boolean;
}): ReactElement {
  return (
    <Magpie.Field label={label} disabled={disabled}>
      <Magpie.RadioGroup<T | null>
        aria-label={label}
        className={
          compact
            ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2"
            : "grid grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2"
        }
        onValueChange={(next) => next !== null && onChange(next)}
        value={value ?? null}
      >
        {options.map((option) => (
          <RadioField key={option.value} {...option} />
        ))}
      </Magpie.RadioGroup>
    </Magpie.Field>
  );
}

/** A few short alternatives with a single current value. */
export function ChoiceLine<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: string | null;
  value: T;
  options: readonly (ChoiceOption<T> & { icon?: ReactNode })[];
  onChange: (value: T) => void;
}): ReactElement {
  return (
    // Base Field would give every segment its group’s name, hiding the individual options.
    <div className="cromma-field">
      <span aria-hidden="true" className="cromma-field-label">
        {label}
      </span>
      <Magpie.Segmented
        block
        aria-label={label}
        onValueChange={onChange}
        options={options}
        value={value}
      />
      {hint && <Hint aria-live="polite">{hint}</Hint>}
    </div>
  );
}
