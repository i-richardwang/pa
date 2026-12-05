import {
  ArrowRightIcon,
  BookOpenIcon,
  ChartBarIcon,
  HistoryIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  MessageSquareQuoteIcon,
  PlusIcon,
  SettingsIcon,
  UserIcon,
} from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { SHELL_PATHS } from "./navigation.ts";

export function DiamondFilled({ className }: { className?: string }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      className={cn("size-4 shrink-0 text-pa-faint", className)}
      fill="none"
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        d="M3.68478 8.91919C3.1771 8.41151 3.1771 7.5884 3.68478 7.08072L7.08072 3.68478C7.5884 3.1771 8.41151 3.1771 8.91919 3.68478L12.3151 7.08072C12.8228 7.5884 12.8228 8.41151 12.3151 8.91919L8.91919 12.3151C8.41151 12.8228 7.5884 12.8228 7.08072 12.3151L3.68478 8.91919Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function DiamondOutline({ className }: { className?: string }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      className={cn("size-4 shrink-0 text-pa-faint", className)}
      fill="none"
      viewBox="0 0 16 16"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        clipRule="evenodd"
        d="M7.99995 4.60402L4.60402 7.99995L7.99995 11.3959L11.3959 7.99995L7.99995 4.60402ZM3.68478 7.08072C3.1771 7.5884 3.1771 8.41151 3.68478 8.91919L7.08072 12.3151C7.5884 12.8228 8.41151 12.8228 8.91919 12.3151L12.3151 8.91919C12.8228 8.41151 12.8228 7.5884 12.3151 7.08072L8.91919 3.68478C8.41151 3.1771 7.5884 3.1771 7.08072 3.68478L3.68478 7.08072Z"
        fill="currentColor"
        fillRule="evenodd"
      />
    </svg>
  );
}

export type PaletteItem =
  | { kind: "action"; id: string; label: string; path?: string; keywords?: readonly string[] }
  | { kind: "nav"; key: string; path: string; label: string }
  | { kind: "settings"; tab?: "account" | "keys"; label?: string }
  | { kind: "board"; id: string; name: string }
  | { kind: "report"; id: string; name: string }
  | { kind: "analysis"; id: string; title: string }
  | { kind: "member"; name: string; title: string; memberKind: "measure" | "dimension" }
  | { kind: "metric_domain"; id: string; title: string; synonyms: readonly string[] }
  | {
      kind: "business_term";
      id: string;
      canonicalTerm: string;
      aliases: readonly string[];
      definition: string;
    };

export type PaletteGroup = {
  value: string;
  items: PaletteItem[];
};

export type PaletteSources = {
  actions?: ReadonlyArray<{
    id: string;
    label: string;
    path?: string;
    keywords?: readonly string[];
  }>;
  boards?: ReadonlyArray<{ id: string; name: string }> | null;
  reports?: ReadonlyArray<{ id: string; name: string }> | null;
  analyses?: ReadonlyArray<{ id: string; title: string }> | null;
  measures?: ReadonlyArray<{ id: string; title: string }> | null;
  dimensions?: ReadonlyArray<{ id: string; title: string }> | null;
  metricDomains?: ReadonlyArray<{ id: string; title: string; synonyms: readonly string[] }> | null;
  businessTerms?: ReadonlyArray<{
    id: string;
    canonicalTerm: string;
    aliases: readonly string[];
    definition: string;
  }> | null;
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
    case "board":
      return item.name;
    case "report":
      return item.name;
    case "analysis":
      return item.title;
    case "member":
      return `${item.title} ${item.name}`;
    case "metric_domain":
      return item.synonyms.length ? `${item.title} ${item.synonyms.join(" ")}` : item.title;
    case "business_term":
      return `${item.canonicalTerm} ${item.aliases.join(" ")} ${item.definition}`.trim();
  }
}

export function itemLabel(item: PaletteItem): string {
  switch (item.kind) {
    case "action":
    case "nav":
      return item.label;
    case "settings":
      return item.label ?? (item.tab === "keys" ? "API 密钥" : "账户信息");
    case "board":
    case "report":
      return item.name;
    case "analysis":
    case "member":
    case "metric_domain":
      return item.title;
    case "business_term":
      return item.canonicalTerm;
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
    case "board":
      return `board:${item.id}`;
    case "report":
      return `report:${item.id}`;
    case "analysis":
      return `analysis:${item.id}`;
    case "member":
      return `member:${item.memberKind}:${item.name}`;
    case "metric_domain":
      return `metric_domain:${item.id}`;
    case "business_term":
      return `business_term:${item.id}`;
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
    case "board":
      return <LayoutDashboardIcon />;
    case "report":
      return <ChartBarIcon />;
    case "analysis":
      return <HistoryIcon />;
    case "member":
      return item.memberKind === "measure" ? <DiamondFilled /> : <DiamondOutline />;
    case "metric_domain":
      return <BookOpenIcon />;
    case "business_term":
      return <MessageSquareQuoteIcon />;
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
    case "board":
      return "看板";
    case "report":
      return "报告";
    case "analysis":
      return "查询记录";
    case "member":
      return item.memberKind === "measure" ? "指标" : "维度";
    case "metric_domain":
      return "指标域";
    case "business_term":
      return "业务术语";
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
    {
      kind: "action",
      id: "new-explore",
      label: "新建探索",
      path: SHELL_PATHS.explore,
      keywords: ["explore", "分析", "查询"],
    },
    ...(sources?.actions ?? []).map(
      (action): PaletteItem => ({
        kind: "action",
        id: action.id,
        label: action.label,
        path: action.path,
        keywords: action.keywords,
      }),
    ),
    ...navItems.map(
      (nav): PaletteItem => ({
        kind: "nav",
        key: nav.key,
        path: nav.path,
        label: nav.label,
      }),
    ),
    ...(options.hasAccount ? [{ kind: "settings" as const, tab: "account" as const }] : []),
    ...(options.hasKeys ? [{ kind: "settings" as const, tab: "keys" as const }] : []),
    ...(options.hasSettings && !options.hasAccount && !options.hasKeys
      ? [{ kind: "settings" as const, label: "设置" }]
      : []),
  ];

  const boards: PaletteItem[] = (sources?.boards ?? []).map((b) => ({
    kind: "board",
    id: b.id,
    name: b.name,
  }));

  const reports: PaletteItem[] = (sources?.reports ?? []).map((r) => ({
    kind: "report",
    id: r.id,
    name: r.name,
  }));

  const analyses: PaletteItem[] = (sources?.analyses ?? []).map((a) => ({
    kind: "analysis",
    id: a.id,
    title: a.title,
  }));

  const metrics: PaletteItem[] = [
    ...(sources?.metricDomains ?? []).map(
      (domain): PaletteItem => ({
        kind: "metric_domain",
        id: domain.id,
        title: domain.title,
        synonyms: domain.synonyms,
      }),
    ),
    ...(sources?.measures ?? []).map(
      (measure): PaletteItem => ({
        kind: "member",
        name: measure.id,
        title: measure.title,
        memberKind: "measure",
      }),
    ),
  ];

  const dimensions: PaletteItem[] = (sources?.dimensions ?? []).map((dimension) => ({
    kind: "member",
    name: dimension.id,
    title: dimension.title,
    memberKind: "dimension",
  }));

  const businessTerms: PaletteItem[] = (sources?.businessTerms ?? []).map((term) => ({
    kind: "business_term",
    id: term.id,
    canonicalTerm: term.canonicalTerm,
    aliases: term.aliases,
    definition: term.definition,
  }));

  const rawGroups: PaletteGroup[] = [
    { value: "快捷操作", items: quickActions },
    { value: "看板", items: boards },
    { value: "报告", items: reports },
    { value: "查询记录", items: analyses },
    { value: "指标", items: metrics },
    { value: "维度", items: dimensions },
    { value: "业务术语", items: businessTerms },
  ];

  return rawGroups.filter((group) => group.items.length > 0);
}
