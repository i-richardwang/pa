import { LoadingMark } from "@pa/result-view";
import type * as React from "react";
import { useEffect, useMemo, useState } from "react";
import {
  Command,
  CommandDialog,
  CommandDialogPopup,
  CommandEmpty,
  type CommandFinalFocus,
  CommandFooter,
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

  // 结果为单一列表，按分组顺序排列，右侧类型标注代替分组标题。
  const items = useMemo<PaletteItem[]>(
    () =>
      buildPaletteGroups(sources, navItems, {
        hasAccount,
        hasKeys,
        hasSettings,
      }).flatMap((group) => group.items),
    [sources, navItems, hasAccount, hasKeys, hasSettings],
  );
  const searching = query.trim() !== "";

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
          items={items}
          itemToStringValue={(it: unknown) => itemText(it as PaletteItem)}
          onValueChange={setQuery}
          value={query}
        >
          <CommandInput aria-label="全局搜索" placeholder={placeholder} />
          {searching ? (
            <CommandPanel>
              <CommandEmpty>
                {isLoading ? <LoadingMark size="small" /> : "没有匹配的结果"}
              </CommandEmpty>
              <CommandList>
                {(item: PaletteItem) => (
                  <CommandItem key={itemKey(item)} onClick={() => pick(item)} value={item}>
                    <span className="flex w-5 shrink-0 justify-center text-secondary [&_svg]:size-6 md:[&_svg]:size-5">
                      {itemIcon(item)}
                    </span>
                    <span className="min-w-0 flex-1 truncate pb-0.5 leading-none">
                      <span className="text-base">{itemLabel(item)}</span>
                    </span>
                    <span className="pb-0.5 text-sm text-tertiary capitalize">
                      {itemHint(item)}
                    </span>
                  </CommandItem>
                )}
              </CommandList>
            </CommandPanel>
          ) : null}
          <CommandFooter>
            {searching ? (
              <>
                <span className="flex-1" />
                <CommandKbd>↑</CommandKbd>
                <CommandKbd>↓</CommandKbd>
                <CommandKbd>↵</CommandKbd>
              </>
            ) : (
              <>
                <span className="flex-1 text-tertiary">搜索指标、维度、报告、看板和页面</span>
                <CommandKbd>Esc</CommandKbd>
              </>
            )}
          </CommandFooter>
        </Command>
      </CommandDialogPopup>
    </CommandDialog>
  );
}
