import type * as React from "react";
import {
  InspectorRow,
  Select,
  SelectItem,
  SelectLabel,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "#/ui/index";

export const GHOST_SELECT_TRIGGER = "w-auto justify-end";
export const ROWS_CONTENT_CLASS = "px-0 md:px-0";

export function StyleSelectRow<K extends string>({
  label,
  items,
  value,
  disabledKeys,
  onValueChange,
}: {
  label: string;
  items: Record<K, string>;
  value: K;
  disabledKeys?: ReadonlySet<K>;
  onValueChange: (value: K) => void;
}): React.ReactElement {
  const keys = Object.keys(items) as K[];
  return (
    <Select
      onValueChange={(next) => {
        if (typeof next === "string" && next in items) onValueChange(next as K);
      }}
      value={value}
    >
      <InspectorRow indent label={<SelectLabel>{label}</SelectLabel>}>
        <SelectTrigger
          aria-label={label}
          className={GHOST_SELECT_TRIGGER}
          size="sm"
          variant="ghost"
        >
          <SelectValue>{items[value]}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {keys.map((key) => (
            <SelectItem disabled={disabledKeys?.has(key)} key={key} value={key}>
              {items[key]}
            </SelectItem>
          ))}
        </SelectPopup>
      </InspectorRow>
    </Select>
  );
}
