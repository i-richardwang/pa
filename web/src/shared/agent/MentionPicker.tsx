import { LoadingMark } from "@pa/result-view";
import { AtSignIcon } from "lucide-react";
import type { ReactElement, RefObject } from "react";
import {
  Button,
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "#/ui/index";
import type { Mention } from "./copilot_context";
import { type Mentionable, useMentionables } from "./mentions";

/** The button that names an object in the message, and the searchable list it opens. */
export function MentionPicker({
  open,
  onOpenChange,
  onPick,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (mention: Mention) => void;
  returnFocus: RefObject<HTMLElement | null>;
}): ReactElement {
  const { items, loading } = useMentionables(open);
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger render={<Button size="xs" variant="tertiary" />}>
        <AtSignIcon aria-hidden="true" className="size-3.5" />
        引用
      </PopoverTrigger>
      <PopoverPopup
        aria-label="引用指标、视图、看板或数据源"
        className="flex max-h-80 flex-col overflow-hidden"
        finalFocus={returnFocus}
        side="top"
        width="large"
      >
        <Command items={items} itemToStringValue={(item) => (item as Mentionable).title}>
          <CommandInput
            aria-label="搜索要引用的对象"
            compact
            placeholder="搜索指标、视图、看板或数据源"
          />
          <CommandPanel className="p-1.5">
            <CommandEmpty className="text-xs">
              {loading ? <LoadingMark size="small" /> : "没有匹配的对象"}
            </CommandEmpty>
            <CommandList>
              {(item: Mentionable) => (
                <CommandItem
                  className="h-8 px-2.5 text-xs"
                  key={`${item.kind}:${item.id}`}
                  onClick={() => onPick({ kind: item.kind, id: item.id, title: item.title })}
                  value={item}
                >
                  <span className="min-w-0 flex-1 truncate text-primary">{item.title}</span>
                  <span className="shrink-0 text-2xs text-tertiary">{item.hint}</span>
                </CommandItem>
              )}
            </CommandList>
          </CommandPanel>
        </Command>
      </PopoverPopup>
    </Popover>
  );
}
