import {
  ArrowRightIcon,
  BlocksIcon,
  BookmarkIcon,
  FileCheckIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  PlusIcon,
  SettingsIcon,
  UserIcon,
} from "lucide-react";
import type * as React from "react";
import { SHELL_PATHS } from "./navigation.ts";

export type PaletteItem =
  | { kind: "action"; id: string; label: string; path?: string; keywords?: readonly string[] }
  | { kind: "nav"; key: string; path: string; label: string }
  | { kind: "settings"; tab?: "account" | "keys"; label?: string }
  | { kind: "view"; id: string; title: string; description: string; domain?: string }
  | { kind: "personal" | "term"; id: string; title: string; description: string }
  | { kind: "unit"; id: string; title: string; description: string }
  | { kind: "board"; id: string; title: string; preset: "dashboard" | "report" }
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
  boards?: ReadonlyArray<{ id: string; title: string; preset: "dashboard" | "report" }> | null;
  artifacts?: ReadonlyArray<{ id: string; title: string }> | null;
  isLoading?: boolean;
};

export function itemText(item: PaletteItem): string {
  switch (item.kind) {
    case "action":
      return item.keywords?.length ? `${item.label} ${item.keywords.join(" ")}` : item.label;
    case "nav":
      return `${item.label} ${item.path}`;
    case "settings":
      return item.label ?? (item.tab === "keys" ? "API 密钥 keys" : "账户设置");
    case "view":
      return `${item.title} ${item.id} ${item.domain ?? ""} ${item.description}`.trim();
    case "term":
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
      return item.label ?? (item.tab === "keys" ? "API 密钥" : "账户信息");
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
      return <ArrowRightIcon />;
    case "settings":
      if (item.tab === "keys") return <KeyRoundIcon />;
      if (item.tab === "account") return <UserIcon />;
      return <SettingsIcon />;
    case "view":
      return <LayoutGridIcon />;
    case "term":
    case "personal":
    case "unit":
      return <BlocksIcon />;
    case "board":
      return item.preset === "report" ? <FileCheckIcon /> : <LayoutDashboardIcon />;
    case "artifact":
      return <BookmarkIcon />;
  }
}

export function itemHint(item: PaletteItem): string {
  switch (item.kind) {
    case "action":
      return "快捷操作";
    case "nav":
      return "页面";
    case "settings":
      return "设置";
    case "view":
      return "官方视图";
    case "term":
      return "业务术语";
    case "personal":
      return "我的指标";
    case "unit":
      return "官方指标";
    case "board":
      return item.preset === "report" ? "定稿汇报" : "看板";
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
      return `${SHELL_PATHS.studio}?view=${encodeURIComponent(item.id)}`;
    case "term":
      return `/units?tab=terms&term=${encodeURIComponent(item.id)}`;
    case "personal":
    case "unit":
      return `${SHELL_PATHS.studio}?unit=${encodeURIComponent(item.id)}`;
    case "board":
      return `${SHELL_PATHS.boards}/${encodeURIComponent(item.id)}`;
    case "artifact":
      return `${SHELL_PATHS.studio}?artifact=${encodeURIComponent(item.id)}`;
    case "settings":
      return null;
  }
}

export function buildPaletteGroups(
  sources: PaletteSources | undefined,
  navItems: readonly { key: string; path: string; label: string }[],
  options: {
    hasAccount?: boolean;
    hasKeys?: boolean;
    hasSettings?: boolean;
  } = {},
): PaletteGroup[] {
  const quickActions: PaletteItem[] = [
    { kind: "action", id: "create", label: "新建看板", path: "/boards?create=true" },
    {
      kind: "action",
      id: "new-analysis",
      label: "打开探索",
      path: SHELL_PATHS.studio,
      keywords: ["studio", "分析", "提问", "对话"],
    },
    ...navItems
      .filter((n) => n.key !== "studio")
      .map((nav): PaletteItem => ({ kind: "nav", key: nav.key, path: nav.path, label: nav.label })),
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
        description: [t.definition, ...t.aliases].join(" "),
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
