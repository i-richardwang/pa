import { Select } from "@base-ui/react/select";
import { type Ref, useRef } from "react";
import { ChevronDownGlyph, TickGlyph } from "./magpie/components/ui/cromma/glyphs";
import { PopupAlign } from "./magpie/components/ui/cromma/popup-align";
import { PopupArea } from "./magpie/components/ui/cromma/popup-area";
import { triggerBox } from "./magpie/components/ui/cromma/trigger";
import { Truncate, TruncateTrigger } from "./magpie/components/ui/cromma/truncate";

// Magpie.Select does not expose its trigger ref or portal positioner. Keep both local to the filter.
export function CategorySelect<T extends string>({
  label,
  options,
  value,
  onValueChange,
  ref,
  sideOffset,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onValueChange: (value: T) => void;
  ref?: Ref<HTMLButtonElement>;
  sideOffset: number;
}) {
  const box = useRef<HTMLSpanElement>(null);
  return (
    <span
      ref={box}
      className={`${triggerBox("quiet")} min-w-0 @max-sm/page:[--cromma-trigger-pad-start:6px] @max-sm/page:[--cromma-trigger-pad-end:4px]`}
    >
      <Select.Root<T>
        items={options}
        value={value}
        onValueChange={(next) => {
          if (next !== null) onValueChange(next);
        }}
      >
        <TruncateTrigger>
          <Select.Trigger ref={ref} aria-label={label} className="cromma-trigger-control">
            <span className="cromma-trigger-value">
              <Truncate>
                <Select.Value placeholder={label} />
              </Truncate>
            </span>
            <Select.Icon className="cromma-trigger-chevron">
              <ChevronDownGlyph />
            </Select.Icon>
          </Select.Trigger>
        </TruncateTrigger>
        <Select.Portal>
          <PopupAlign box={box}>
            {(align) => (
              <Select.Positioner
                align={align}
                sideOffset={sideOffset}
                alignItemWithTrigger={false}
                className="cromma-listbox-positioner"
              >
                <Select.Popup className="cromma-menu-surface cromma-listbox cromma-select-popup cromma-select-popup-small">
                  <PopupArea>
                    <Select.List className="cromma-listbox-list cromma-select-list-small">
                      {options.map((option) => (
                        <Select.Item
                          key={option.value}
                          value={option.value}
                          className="cromma-listbox-item cromma-select-item"
                        >
                          <Select.ItemText className="cromma-listbox-item-label">
                            {option.label}
                          </Select.ItemText>
                          <Select.ItemIndicator className="cromma-listbox-item-tick">
                            <TickGlyph />
                          </Select.ItemIndicator>
                        </Select.Item>
                      ))}
                    </Select.List>
                  </PopupArea>
                </Select.Popup>
              </Select.Positioner>
            )}
          </PopupAlign>
        </Select.Portal>
      </Select.Root>
    </span>
  );
}
