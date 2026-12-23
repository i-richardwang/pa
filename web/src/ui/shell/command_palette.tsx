import { LoadingMark } from "@pa/result-view";
import type * as React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  type CommandFinalFocus,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandKbd,
  CommandList,
  CommandPanel,
} from "#/ui/primitives/command";
import type { NavEntry } from "./navigation.ts";
import {
  buildPaletteGroups,
  idlePaletteGroups,
  itemHint,
  itemIcon,
  itemKey,
  itemLabel,
  itemText,
  type PaletteGroup,
  type PaletteItem,
  paletteItemPath,
  type PaletteSources,
  searchPalette,
} from "./palette_item.tsx";

type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: CommandFinalFocus;
  navItems: readonly NavEntry[];
  sources?: PaletteSources;
  onNavigate: (path: string) => void;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  onSelectItem?: (item: PaletteItem) => void;
  placeholder?: string;
};

export function CommandPalette({
  open,
  onOpenChange,
  finalFocus,
  navItems,
  sources,
  onNavigate,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  onSelectItem,
  placeholder = "跳转至或搜索…",
}: CommandPaletteProps): React.ReactElement {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  const hasAccount = Boolean(onOpenAccount);
  const hasKeys = Boolean(onOpenKeys);
  const hasSettings = Boolean(onOpenSettings);

  const groups = useMemo(
    () => buildPaletteGroups(sources, navItems, { hasAccount, hasKeys, hasSettings }),
    [sources, navItems, hasAccount, hasKeys, hasSettings],
  );
  const searching = query.trim() !== "";
  // Results are one ranked list, so each says what it is; before a query the headings do.
  const shown = useMemo<PaletteGroup[]>(() => {
    if (!searching) return idlePaletteGroups(groups);
    const items = searchPalette(
      groups.flatMap((group) => group.items),
      query,
    );
    return items.length > 0 ? [{ value: "", items }] : [];
  }, [groups, query, searching]);

  const hasResults = searching && shown.length > 0;

  const isLoading = Boolean(
    sources?.isLoading ||
      (sources &&
        [sources.views, sources.units, sources.boards, sources.artifacts].some(
          (source) => source === null,
        )),
  );

  function pick(item: PaletteItem): void {
    onOpenChange(false);
    if (onSelectItem) {
      onSelectItem(item);
      return;
    }
    if (item.kind === "settings") {
      if (item.tab === "keys") {
        onOpenKeys?.();
      } else if (item.tab === "account") {
        onOpenAccount?.();
      } else {
        onOpenSettings?.();
      }
      return;
    }
    const targetPath = paletteItemPath(item);
    if (targetPath) onNavigate(targetPath);
  }

  return (
    <CommandDialog onOpenChange={onOpenChange} open={open}>
      <CommandDialogPopup finalFocus={finalFocus}>
        <Command
          items={shown}
          itemToStringValue={(item: unknown) => itemText(item as PaletteItem)}
          mode="none"
          onValueChange={(value, details) => {
            // Picking a result closes the palette; its text must not flash through the input.
            if (details.reason !== "item-press") setQuery(value);
          }}
          value={query}
        >
          <CommandInput aria-label="全局搜索" placeholder={placeholder} />
          <CommandPanel>
            <CommandEmpty>
              {isLoading ? (
                <LoadingMark size="small" />
              ) : sources?.incomplete ? (
                "没有找到。部分内容没能加载，稍后再搜一次"
              ) : (
                "没有匹配的结果"
              )}
            </CommandEmpty>
            <CommandList>
              {(group: PaletteGroup) => (
                <CommandGroup items={group.items} key={group.value}>
                  {group.value ? <CommandGroupLabel>{group.value}</CommandGroupLabel> : null}
                  <CommandCollection>
                    {(item: PaletteItem) => {
                      const hint = searching ? itemHint(item) : null;
                      return (
                        <CommandItem key={itemKey(item)} onClick={() => pick(item)} value={item}>
                          <span className="flex w-5 shrink-0 justify-center text-secondary [&_svg]:size-5 [&_svg]:stroke-[1.6]">
                            {itemIcon(item)}
                          </span>
                          <span
                            className="min-w-0 flex-1 truncate text-base"
                            title={itemLabel(item)}
                          >
                            {itemLabel(item)}
                          </span>
                          {hint ? (
                            <span className="shrink-0 text-tertiary text-xs">{hint}</span>
                          ) : null}
                        </CommandItem>
                      );
                    }}
                  </CommandCollection>
                </CommandGroup>
              )}
            </CommandList>
          </CommandPanel>
          <CommandFooter className={hasResults ? "max-md:hidden" : undefined}>
            {hasResults ? (
              <>
                <CommandKbd>↑</CommandKbd>
                <CommandKbd>↓</CommandKbd>
                <span className="mr-2.5 text-tertiary max-md:hidden">选择</span>
                <CommandKbd>↵</CommandKbd>
                <span className="text-tertiary max-md:hidden">打开</span>
              </>
            ) : (
              <>
                <span className="flex-1 text-tertiary">搜索视图、指标、看板与业务术语</span>
                <CommandKbd>Esc</CommandKbd>
              </>
            )}
          </CommandFooter>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
