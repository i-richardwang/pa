import { LoadingMark } from "@pa/result-view";
import type * as React from "react";
import { useEffect, useMemo, useState } from "react";
import { AutocompleteGroupLabel } from "#/ui/primitives/autocomplete";
import {
  Command,
  CommandCollection,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  type CommandFinalFocus,
  CommandFooter,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandKbd,
  CommandList,
  CommandPanel,
} from "#/ui/primitives/command";
import { SHELL_PATHS } from "./navigation.ts";
import {
  buildPaletteGroups,
  itemHint,
  itemIcon,
  itemKey,
  itemLabel,
  itemText,
  type PaletteGroup,
  type PaletteItem,
  type PaletteSources,
} from "./palette_item.tsx";

export type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  finalFocus?: CommandFinalFocus;
  navItems: readonly { key: string; path: string; label: string }[];
  sources?: PaletteSources;
  onNavigate: (path: string) => void;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  onSelectItem?: (item: PaletteItem) => void;
  placeholder?: string;
};

function defaultPathForItem(item: PaletteItem): string | null {
  switch (item.kind) {
    case "action":
      return item.path ?? null;
    case "nav":
      return item.path;
    case "board":
      return `${SHELL_PATHS.boards}/${encodeURIComponent(item.id)}`;
    case "report":
      return `${SHELL_PATHS.reports}/${encodeURIComponent(item.id)}`;
    case "analysis":
      return `${SHELL_PATHS.explore}?from_run=${encodeURIComponent(item.id)}`;
    case "member":
      return `${SHELL_PATHS.catalog}?tab=${item.memberKind === "dimension" ? "dimensions" : "metrics"}&q=${encodeURIComponent(item.title)}`;
    case "metric_domain":
      return `${SHELL_PATHS.catalog}?tab=metrics&q=${encodeURIComponent(item.title)}`;
    case "business_term":
      return `${SHELL_PATHS.catalog}?tab=terms&q=${encodeURIComponent(item.canonicalTerm)}`;
    case "settings":
      return null;
  }
}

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

  const groups = useMemo<PaletteGroup[]>(
    () =>
      buildPaletteGroups(sources, navItems, {
        hasAccount,
        hasKeys,
        hasSettings,
      }),
    [sources, navItems, hasAccount, hasKeys, hasSettings],
  );

  const isLoading = Boolean(
    sources?.isLoading ||
      (sources &&
        [
          sources.boards,
          sources.reports,
          sources.analyses,
          sources.measures,
          sources.dimensions,
          sources.metricDomains,
          sources.businessTerms,
        ].some((source) => source === null)),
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
    const targetPath = defaultPathForItem(item);
    if (targetPath) onNavigate(targetPath);
  }

  return (
    <CommandDialog onOpenChange={onOpenChange} open={open}>
      <CommandDialogPopup finalFocus={finalFocus}>
        <Command
          items={groups}
          itemToStringValue={(it: unknown) => itemText(it as PaletteItem)}
          onValueChange={setQuery}
          value={query}
        >
          <CommandInput aria-label="全局搜索" placeholder={placeholder} />
          <CommandPanel>
            <CommandEmpty>
              {isLoading ? <LoadingMark size="small" /> : "没有匹配的结果"}
            </CommandEmpty>
            <CommandList>
              {(group: PaletteGroup) => (
                <CommandGroup items={group.items} key={group.value}>
                  <AutocompleteGroupLabel className="px-3.5 pt-2 pb-1 font-normal text-2xs text-pa-faint">
                    {group.value}
                  </AutocompleteGroupLabel>
                  <CommandCollection>
                    {(item: PaletteItem) => (
                      <CommandItem key={itemKey(item)} onClick={() => pick(item)} value={item}>
                        <span className="flex w-5 shrink-0 justify-center text-pa-muted [&_svg]:size-4">
                          {itemIcon(item)}
                        </span>
                        <span className="min-w-0 flex-1 truncate pb-0.5 leading-none">
                          {itemLabel(item)}
                        </span>
                        <span className="shrink-0 pb-0.5 text-pa-faint text-sm">
                          {itemHint(item)}
                        </span>
                      </CommandItem>
                    )}
                  </CommandCollection>
                </CommandGroup>
              )}
            </CommandList>
          </CommandPanel>
          <CommandFooter>
            <span className="min-w-0 flex-1 truncate">
              搜索快捷操作、看板、报告、指标、维度与业务术语
            </span>
            {isLoading ? <LoadingMark decorative size="small" /> : null}
            <span className="flex shrink-0 items-center gap-1">
              <CommandKbd>↑↓</CommandKbd>
              <CommandKbd>↵</CommandKbd>
              <CommandKbd>esc</CommandKbd>
            </span>
          </CommandFooter>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
