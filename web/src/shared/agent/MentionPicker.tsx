import { LoadingMark } from "@pa/result-view";
import { AtSignIcon } from "lucide-react";
import type { ReactElement, RefObject } from "react";
import {
  Button,
  Command,
  CommandCollection,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "#/ui/index";
import { type Mention, mentionKey } from "./copilot_context";
import { type MentionGroup, useMentionables } from "./mentions";

/** The button that names an object in the message, and the searchable list it opens. */
export function MentionPicker({
  open,
  onOpenChange,
  onPick,
  composer,
  returnFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (mention: Mention) => void;
  /** The box the message is written in, which the list stands on rather than covers. */
  composer: RefObject<HTMLElement | null>;
  returnFocus: RefObject<HTMLElement | null>;
}): ReactElement {
  const { groups, loading } = useMentionables(open);
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label="引用"
            circular
            size="icon-sm"
            title="引用指标、视图或看板（@）"
            variant="tertiary-subtle"
          />
        }
      >
        <AtSignIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup
        anchor={composer}
        aria-label="引用指标、视图、看板、业务术语或数据源"
        className="flex max-h-[min(20rem,var(--available-height))] w-(--anchor-width) max-w-md flex-col overflow-hidden"
        finalFocus={returnFocus}
        side="top"
      >
        <Command items={groups} itemToStringValue={(item) => (item as Mention).title}>
          <CommandInput
            aria-label="搜索要引用的对象"
            compact
            placeholder="搜索指标、视图、看板等"
          />
          <CommandPanel className="p-1.5">
            <CommandEmpty className="text-xs">
              {loading ? <LoadingMark size="small" /> : "没有匹配的对象"}
            </CommandEmpty>
            <CommandList>
              {(group: MentionGroup) => (
                <CommandGroup items={group.items} key={group.value}>
                  <CommandGroupLabel className="px-2.5 text-2xs">{group.value}</CommandGroupLabel>
                  <CommandCollection>
                    {(item: Mention) => (
                      <CommandItem
                        className="h-8 px-2.5 text-xs pointer-coarse:h-10"
                        key={mentionKey(item)}
                        onClick={() => onPick(item)}
                        value={item}
                      >
                        <span className="min-w-0 truncate text-primary">{item.title}</span>
                      </CommandItem>
                    )}
                  </CommandCollection>
                </CommandGroup>
              )}
            </CommandList>
          </CommandPanel>
        </Command>
      </PopoverPopup>
    </Popover>
  );
}
