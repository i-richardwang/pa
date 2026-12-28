import { foldText, matchExcerpt } from "#/lib/search";
import { boardLayout, type BoardSummary } from "@pa/server/console-protocol";
import {
  BookAIcon,
  BookmarkIcon,
  ChartColumnIcon,
  FileTextIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  PlusIcon,
  SettingsIcon,
  SigmaIcon,
  UserIcon,
} from "lucide-react";
import type * as React from "react";
import { NavIcon } from "./nav_icon.tsx";
import { type NavEntry, SHELL_PATHS } from "./navigation.ts";

type PaletteBoard = Pick<BoardSummary, "id" | "title" | "preset" | "layout_mode">;

export type PaletteItem =
  | { kind: "action"; id: string; label: string; path?: string }
  | ({ kind: "nav" } & Pick<NavEntry, "key" | "path" | "label" | "icon" | "keywords">)
  | { kind: "settings"; tab?: "account" | "keys"; label?: string }
  | { kind: "view"; id: string; title: string; description: string; domain?: string }
  | {
      kind: "personal" | "term";
      id: string;
      title: string;
      description: string;
      aliases?: string[];
    }
  | { kind: "unit"; id: string; title: string; description: string }
  | ({ kind: "board" } & PaletteBoard)
  | { kind: "artifact"; id: string; title: string };

export type PaletteGroup = {
  value: string;
  items: PaletteItem[];
};

/** Searchable lists; `null` marks a list still loading. */
export type PaletteSources = {
  views?: ReadonlyArray<{ id: string; title: string; description: string; domain?: string }> | null;
  personal?: ReadonlyArray<{ id: string; title: string; description?: string }>;
  terms?: ReadonlyArray<{ id: string; name: string; definition: string; aliases: string[] }>;
  units?: ReadonlyArray<{ id: string; title: string; description: string }> | null;
  boards?: ReadonlyArray<PaletteBoard> | null;
  artifacts?: ReadonlyArray<{ id: string; title: string }> | null;
  isLoading?: boolean;
  /** Some list did not load, so finding nothing does not mean there is nothing. */
  incomplete?: boolean;
};

export function itemText(item: PaletteItem): string {
  switch (item.kind) {
    case "action":
      return item.label;
    case "nav":
      return [item.label, item.key, ...(item.keywords ?? [])].join(" ");
    case "settings":
      return `${itemLabel(item)} ${item.tab === "keys" ? "key mcp 接入" : "账号 权限"}`;
    case "view":
      return `${item.title} ${item.id} ${item.domain ?? ""} ${item.description}`.trim();
    case "term":
      return [item.title, item.description, ...(item.aliases ?? [])].join(" ");
    case "personal":
    case "unit":
      return `${item.title} ${item.id} ${item.description}`.trim();
    case "board":
    case "artifact":
      return item.title;
  }
}

export function itemLabel(item: PaletteItem): string {
  switch (item.kind) {
    case "action":
    case "nav":
      return item.label;
    case "settings":
      return item.label ?? (item.tab === "keys" ? "API 密钥" : "账户");
    case "view":
    case "term":
    case "personal":
    case "unit":
    case "board":
    case "artifact":
      return item.title;
  }
}

export function itemKey(item: PaletteItem): string {
  switch (item.kind) {
    case "action":
      return `action:${item.id}`;
    case "nav":
      return `nav:${item.key}`;
    case "settings":
      return `settings:${item.tab ?? "default"}`;
    case "view":
    case "term":
    case "personal":
    case "unit":
    case "board":
    case "artifact":
      return `${item.kind}:${item.id}`;
  }
}

export function itemIcon(item: PaletteItem): React.ReactElement {
  switch (item.kind) {
    case "action":
      return <PlusIcon />;
    case "nav":
      return <NavIcon name={item.icon} />;
    case "settings":
      if (item.tab === "keys") return <KeyRoundIcon />;
      if (item.tab === "account") return <UserIcon />;
      return <SettingsIcon />;
    case "view":
      return <ChartColumnIcon />;
    case "term":
      return <BookAIcon />;
    case "personal":
    case "unit":
      return <SigmaIcon />;
    case "board":
      return boardLayout(item) === "document" ? <FileTextIcon /> : <LayoutDashboardIcon />;
    case "artifact":
      return <BookmarkIcon />;
  }
}

/** What kind of object a result is; commands and pages name themselves. */
export function itemHint(item: PaletteItem): string | null {
  switch (item.kind) {
    case "action":
    case "nav":
    case "settings":
      return null;
    case "view":
      return "官方视图";
    case "term":
      return "业务术语";
    case "personal":
      return "我的指标";
    case "unit":
      return "官方指标";
    case "board":
      return boardLayout(item) === "document" ? "分析报告" : "看板";
    case "artifact":
      return "已存视图";
  }
}

/** Where selecting an item navigates; `null` for items that open a dialog instead. */
export function paletteItemPath(item: PaletteItem): string | null {
  switch (item.kind) {
    case "action":
      return item.path ?? null;
    case "nav":
      return item.path;
    case "view":
      return `${SHELL_PATHS.explore}?view=${encodeURIComponent(item.id)}`;
    case "term":
      return `/terms?term=${encodeURIComponent(item.id)}`;
    case "personal":
    case "unit":
      return `${SHELL_PATHS.explore}?unit=${encodeURIComponent(item.id)}`;
    case "board":
      return `${SHELL_PATHS.boards}/${encodeURIComponent(item.id)}`;
    case "artifact":
      return `${SHELL_PATHS.explore}?artifact=${encodeURIComponent(item.id)}`;
    case "settings":
      return null;
  }
}

export function buildPaletteGroups(
  sources: PaletteSources | undefined,
  navItems: readonly NavEntry[],
  options: {
    hasAccount?: boolean;
    hasKeys?: boolean;
    hasSettings?: boolean;
  } = {},
): PaletteGroup[] {
  const quickActions: PaletteItem[] = [
    { kind: "action", id: "create", label: "新建看板或报告", path: "/boards?create=true" },
    ...navItems.map(
      ({ key, path, label, icon, keywords }): PaletteItem => ({
        kind: "nav",
        key,
        path,
        label,
        icon,
        keywords,
      }),
    ),
    ...(options.hasAccount ? [{ kind: "settings" as const, tab: "account" as const }] : []),
    ...(options.hasKeys ? [{ kind: "settings" as const, tab: "keys" as const }] : []),
    ...(options.hasSettings && !options.hasAccount && !options.hasKeys
      ? [{ kind: "settings" as const, label: "设置" }]
      : []),
  ];
  const rawGroups: PaletteGroup[] = [
    { value: "快捷操作", items: quickActions },
    {
      value: "官方视图",
      items: (sources?.views ?? []).map((view) => ({ kind: "view", ...view })),
    },
    {
      value: "官方指标",
      items: (sources?.units ?? []).map((unit) => ({ kind: "unit", ...unit })),
    },
    {
      value: "我的指标",
      items: (sources?.personal ?? []).map((m) => ({
        kind: "personal",
        id: m.id,
        title: m.title,
        description: m.description ?? "",
      })),
    },
    {
      value: "业务术语",
      items: (sources?.terms ?? []).map((t) => ({
        kind: "term",
        id: t.id,
        title: t.name,
        description: t.definition,
        aliases: t.aliases,
      })),
    },
    { value: "看板", items: (sources?.boards ?? []).map((board) => ({ kind: "board", ...board })) },
    {
      value: "已存视图",
      items: (sources?.artifacts ?? []).map((artifact) => ({ kind: "artifact", ...artifact })),
    },
  ];
  return rawGroups.filter((group) => group.items.length > 0);
}

const RECENT_BOARDS = 4;

/** Before a query: the boards one was likely looking for, then what can be started from here. */
export function idlePaletteGroups(groups: readonly PaletteGroup[]): PaletteGroup[] {
  const itemsOf = (value: string) => groups.find((group) => group.value === value)?.items ?? [];
  return [
    { value: "最近看板", items: itemsOf("看板").slice(0, RECENT_BOARDS) },
    {
      value: "快捷操作",
      items: itemsOf("快捷操作").filter(
        (item) =>
          item.kind === "action" ||
          (item.kind === "nav" && (item.key === "explore" || item.key === "chat")),
      ),
    },
  ].filter((group) => group.items.length > 0);
}

function searchFields(item: Extract<PaletteItem, { description: string }>) {
  return [
    ...("aliases" in item ? (item.aliases ?? []) : []),
    "domain" in item ? item.domain : undefined,
    item.description,
  ];
}

export function resultHint(item: PaletteItem, query: string) {
  const type = itemHint(item);
  if (!type || !("description" in item)) return type;
  const label = foldText(item.title);
  const words = foldText(query.trim())
    .split(/\s+/)
    .filter((word) => word && !label.includes(word));
  if (!words.length) return type;
  const fields = searchFields(item);
  const pieces = new Set<string>();
  for (const word of words) {
    const value = fields.find((field) => field && foldText(field).includes(word));
    if (value) pieces.add(matchExcerpt(word, value));
    else if (item.kind !== "term" && foldText(item.id) === word) pieces.add("代码匹配");
  }
  return [type, ...pieces].join(" · ");
}

export function searchPalette(items: readonly PaletteItem[], query: string): PaletteItem[] {
  const phrase = foldText(query.trim());
  const words = phrase.split(/\s+/).filter(Boolean);
  const ranked: PaletteItem[][] = [[], [], [], [], []];
  for (const item of items) {
    const label = foldText(itemLabel(item));
    if (label.startsWith(phrase)) ranked[0].push(item);
    else if (words.every((word) => label.includes(word))) ranked[1].push(item);
    else if ("aliases" in item && item.aliases?.some((alias) => foldText(alias).includes(phrase)))
      ranked[2].push(item);
    else {
      const text = foldText(
        "description" in item ? [item.title, ...searchFields(item)].join(" ") : itemText(item),
      );
      if (words.every((word) => text.includes(word))) ranked[3].push(item);
      else if ("description" in item && item.kind !== "term" && foldText(item.id) === phrase)
        ranked[4].push(item);
    }
  }
  return ranked.flat();
}
