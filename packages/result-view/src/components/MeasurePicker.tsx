import { ChevronDown } from "lucide-react";
import { CardMenu } from "./CardMenu.tsx";

/** The measure being read, and the way to another one of the same result. */
export function MeasurePicker({
  options,
  active,
  onChange,
}: {
  options: readonly { key: string; title: string }[];
  active: { key: string; title: string };
  onChange: (key: string) => void;
}) {
  return (
    <CardMenu
      label={`切换指标，当前为${active.title}`}
      className="-ml-1.5 inline-flex h-7 min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-md px-1.5 text-primary text-xs hover:bg-trans-5 aria-expanded:bg-trans-5 pa-focus"
      trigger={
        <>
          <span className="truncate font-book">{active.title}</span>
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-tertiary" />
        </>
      }
      entries={options.map(({ key, title }) => ({
        key,
        label: title,
        checked: key === active.key,
        onSelect: () => onChange(key),
      }))}
    />
  );
}
