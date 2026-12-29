import type * as React from "react";
import { useMemo } from "react";
import { useOverlayDraft, useOverlayTarget } from "#/ui/kit/overlay_session";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import type { NavEntry } from "./navigation.ts";
import {
  buildPaletteGroups,
  idlePaletteGroups,
  resultHint,
  itemIcon,
  itemKey,
  itemLabel,
  type PaletteGroup,
  type PaletteItem,
  paletteItemPath,
  type PaletteSources,
  searchPalette,
} from "./palette_item.tsx";

const EMPTY_SOURCES: PaletteSources = {};

type CommandPaletteProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  navItems: readonly NavEntry[];
  sources?: PaletteSources;
  onNavigate: (path: string) => void;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  onCreateBoard?: () => void;
  placeholder?: string;
};

export function CommandPalette({
  open,
  onOpenChange,
  navItems,
  sources: current = EMPTY_SOURCES,
  onNavigate,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  onCreateBoard,
  placeholder = "跳转至或搜索…",
}: CommandPaletteProps): React.ReactElement {
  const [query, setQuery] = useOverlayDraft(open, "");
  // The route stops supplying search data as soon as the shortcut closes the palette.
  const { shown: sources, onClosed } = useOverlayTarget(open ? current : null);

  const hasAccount = Boolean(onOpenAccount);
  const hasKeys = Boolean(onOpenKeys);
  const hasSettings = Boolean(onOpenSettings);

  const groups = useMemo(
    () => buildPaletteGroups(sources ?? undefined, navItems, { hasAccount, hasKeys, hasSettings }),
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

  const isLoading = Boolean(
    sources?.isLoading ||
      (sources &&
        [sources.views, sources.units, sources.boards, sources.artifacts].some(
          (source) => source === null,
        )),
  );

  function pick(item: PaletteItem): void {
    if (!open) return;
    if (item.kind === "create-board" && onCreateBoard) {
      onCreateBoard();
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
    <Magpie.CommandPalette
      aria-label="全局搜索"
      open={open}
      onOpenChange={onOpenChange}
      onClosed={() => {
        onClosed();
        setQuery("");
      }}
      term={query}
      onTermChange={setQuery}
      placeholder={placeholder}
      hint="搜索看板、指标、视图和术语"
      empty={sources?.incomplete ? "没有找到。部分内容没能加载，稍后再搜一次" : "没有匹配的结果"}
      searching={isLoading}
      groups={shown.map((group) => ({
        key: group.value || "matches",
        label:
          sources?.incomplete && searching
            ? "搜索结果 · 部分内容未加载，请重新搜索"
            : group.value || "搜索结果",
        items: group.items.map((item) => {
          const path = paletteItemPath(item);
          const hint = searching ? (resultHint(item, query) ?? undefined) : undefined;
          return {
            key: itemKey(item),
            title: itemLabel(item),
            description: hint,
            icon: itemIcon(item),
            // 新建操作在原页执行，修饰键和复制链接仍可使用独立的创建地址。
            render: path ? (
              // biome-ignore lint/a11y/useAnchorContent: Magpie 在渲染结果时把标题、类型和图标传入链接
              <a
                href={path}
                aria-label={[itemLabel(item), hint].filter(Boolean).join(" · ")}
                onClick={(event) => {
                  if (
                    event.button ||
                    event.metaKey ||
                    event.ctrlKey ||
                    event.shiftKey ||
                    event.altKey
                  )
                    return;
                  event.preventDefault();
                  pick(item);
                }}
              />
            ) : (
              <button type="button" onClick={() => pick(item)} />
            ),
          };
        }),
      }))}
    />
  );
}
