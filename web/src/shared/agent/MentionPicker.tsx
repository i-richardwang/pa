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
  Magpie,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "#/ui/index";
import { type Mention, mentionKey } from "./copilot_context";
import { type MentionGroup, useMentionables } from "./mentions";

/** The button that names an object in the message, and the searchable list it opens. */
export function MentionPicker({
  open,
  disabled,
  onOpenChange,
  onPick,
  composer,
  returnFocus,
}: {
  open: boolean;
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (mention: Mention) => void;
  /** The box the message is written in, which the list stands on rather than covers. */
  composer: RefObject<HTMLElement | null>;
  returnFocus: RefObject<HTMLElement | null>;
}): ReactElement {
  const { groups, loading, incomplete, retry, retrying } = useMentionables(open);
  return (
    <Popover onOpenChange={onOpenChange} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label="引用"
            disabled={disabled}
            title="引用指标、视图、看板、业务术语或数据源"
            variant="tertiary-subtle"
          />
        }
      >
        <AtSignIcon aria-hidden="true" /> 引用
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
          {incomplete ? (
            <div
              className="flex items-center justify-between px-4 pt-2 text-caption text-ink-2"
              role="status"
            >
              部分引用未能加载
              <Button loading={retrying} onClick={retry} size="xs" variant="tertiary">
                重试
              </Button>
            </div>
          ) : null}
          <CommandPanel className="p-1.5">
            <CommandEmpty className="text-caption">
              {loading ? (
                <Magpie.Spinner aria-label="正在读取引用" size="sm" />
              ) : incomplete ? (
                "已加载的对象中没有匹配项"
              ) : (
                "没有匹配的对象"
              )}
            </CommandEmpty>
            <CommandList>
              {(group: MentionGroup) => (
                <CommandGroup items={group.items} key={group.value}>
                  <CommandGroupLabel className="px-2.5 text-micro">{group.value}</CommandGroupLabel>
                  <CommandCollection>
                    {(item: Mention) => (
                      <CommandItem
                        className="h-8 px-2.5 text-caption pointer-coarse:h-10"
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
