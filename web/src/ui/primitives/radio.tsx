import { type ReactElement, useId } from "react";
import * as Magpie from "./magpie/components/ui/index";

/** The label fills the card. The description explains the option without changing its name. */
export function RadioField<Value>({
  label,
  description,
  value,
}: {
  label: string;
  description?: string;
  value: Value;
}): ReactElement {
  const title = useId();
  const detail = useId();
  return (
    <div data-slot="choice-card">
      <Magpie.Radio
        value={value}
        aria-labelledby={title}
        aria-describedby={description ? detail : undefined}
      >
        <span id={title}>{label}</span>
        {description && (
          <span id={detail} className="mt-0.5 block text-2xs text-secondary leading-5">
            {description}
          </span>
        )}
      </Magpie.Radio>
    </div>
  );
}
