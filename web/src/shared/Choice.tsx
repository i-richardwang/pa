import type { ReactElement } from "react";
import { cn } from "#/lib/cn";
import { Hint, RadioField, RadioGroup } from "#/ui/index";

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  /** What choosing it leads to, where the label alone does not say. */
  description?: string;
}

/** A choice worth reading before it is made: each option on a card, any part of which picks it. */
export function ChoiceCards<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  /** The option chosen; undefined where the state matches none of them. */
  value: T | undefined;
  options: readonly ChoiceOption<T>[];
  onChange: (value: T) => void;
}): ReactElement {
  return (
    <div className="flex flex-col gap-2">
      <span aria-hidden="true" className="text-secondary text-xs">
        {label}
      </span>
      <RadioGroup<T | null>
        aria-label={label}
        className="grid gap-2 sm:grid-cols-2"
        onValueChange={(next) => next && onChange(next)}
        value={value ?? null}
      >
        {options.map((option) => (
          <div
            className={cn(
              "relative flex flex-col gap-1 rounded-lg border px-3 py-2.5 transition-colors",
              option.value === value
                ? "border-interactive-base bg-blue-weaker"
                : "border-trans-10 hover:border-trans-15 hover:bg-trans-2",
            )}
            key={option.value}
          >
            <RadioField
              className="font-book text-sm [&>[data-slot=radio]]:relative [&>[data-slot=radio]]:z-1 [&>label]:after:absolute [&>label]:after:inset-0"
              label={option.label}
              value={option.value}
            />
            {option.description ? (
              <p className="pl-7 text-2xs text-secondary leading-5 md:pl-6">{option.description}</p>
            ) : null}
          </div>
        ))}
      </RadioGroup>
    </div>
  );
}

/** A choice whose options say it all, on one line with what it decides. */
export function ChoiceLine<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  /** What the current choice brings with it, when that is not obvious. */
  hint?: string | null;
  value: T;
  options: readonly ChoiceOption<T>[];
  onChange: (value: T) => void;
}): ReactElement {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex min-h-6 flex-wrap items-center gap-x-4 gap-y-2">
        <span aria-hidden="true" className="w-14 shrink-0 text-secondary text-xs">
          {label}
        </span>
        <RadioGroup<T>
          aria-label={label}
          className="gap-x-5 text-sm"
          layout="wrap"
          onValueChange={onChange}
          value={value}
        >
          {options.map((option) => (
            <RadioField key={option.value} label={option.label} value={option.value} />
          ))}
        </RadioGroup>
      </div>
      {hint ? <Hint>{hint}</Hint> : null}
    </div>
  );
}

export const VISIBILITY_OPTIONS = [
  { value: "private", label: "仅自己" },
  { value: "shared", label: "团队共享" },
] as const satisfies readonly ChoiceOption<"private" | "shared">[];

/** How a saved card keeps up with its data, in the words every surface uses for it. */
export const UPDATE_OPTIONS = [
  { value: "live", label: "随数据更新", description: "每次打开都用最新数据" },
  { value: "snapshot", label: "固定不变", description: "数字停在现在，适合汇报留档" },
] as const satisfies readonly ChoiceOption<"live" | "snapshot">[];
