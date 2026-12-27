import { measureTitle, type OutputColumn } from "@pa/kernel/protocol";
import { ChevronDown } from "lucide-react";
import { CardMenu } from "./CardMenu.tsx";

type Option = Pick<OutputColumn, "key" | "title" | "value_unit" | "quantity">;

/** The measure being read, and the way to another one of the same result. */
export function MeasurePicker({
  options,
  active,
  disabled,
  onChange,
}: {
  options: readonly Option[];
  active: Option;
  disabled?: boolean;
  onChange: (key: string) => void;
}) {
  const title = measureTitle(active);
  return (
    <CardMenu
      disabled={disabled}
      label={`切换指标，当前为${title}`}
      className="inline-flex min-h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md px-1.5 text-primary text-xs hover:bg-trans-5 aria-expanded:bg-trans-5 pa-focus"
      trigger={
        <>
          <span className="truncate font-book">{title}</span>
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-tertiary" />
        </>
      }
      entries={options.map((option) => ({
        key: option.key,
        label: measureTitle(option),
        checked: option.key === active.key,
        onSelect: () => onChange(option.key),
      }))}
    />
  );
}
