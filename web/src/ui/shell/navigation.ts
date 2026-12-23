export const SHELL_PATHS = {
  studio: "/studio",
  boards: "/boards",
  units: "/units",
  admin: "/admin",
} as const;

type ShellRouteKey = keyof typeof SHELL_PATHS;
type ShellRoutePath = (typeof SHELL_PATHS)[ShellRouteKey];

export type NavIconName = ShellRouteKey;

export type NavEntry = {
  key: ShellRouteKey;
  path: ShellRoutePath;
  label: string;
  icon: NavIconName;
  /** Other words people search for it by. */
  keywords?: readonly string[];
  adminOnly?: boolean;
};

type NavGroup = {
  id: string;
  label: string;
  items: readonly NavEntry[];
};

const SHELL_NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "workspace",
    label: "",
    items: [
      { key: "boards", path: SHELL_PATHS.boards, label: "看板", icon: "boards" },
      {
        key: "studio",
        path: SHELL_PATHS.studio,
        label: "探索",
        icon: "studio",
        keywords: ["分析", "提问", "对话"],
      },
      { key: "units", path: SHELL_PATHS.units, label: "指标字典", icon: "units" },
      {
        key: "admin",
        path: SHELL_PATHS.admin,
        label: "系统管理",
        icon: "admin",
        adminOnly: true,
      },
    ],
  },
];

const SHELL_SHORTCUTS = [
  {
    id: "command_palette",
    key: "k",
    primaryModifier: true,
    withinEditable: true,
    description: "全局搜索",
  },
  {
    id: "toggle_sidebar",
    key: "b",
    primaryModifier: true,
    withinEditable: false,
    description: "收起或展开侧栏",
  },
  {
    id: "toggle_copilot",
    key: "j",
    primaryModifier: true,
    withinEditable: true,
    description: "打开或收起 AI 助手",
  },
  {
    id: "shortcuts_help",
    key: "?",
    primaryModifier: false,
    withinEditable: false,
    description: "快捷键说明",
  },
] as const;

/** The shortcuts that do something here: without a built-in agent, its key stays the browser's. */
export function availableShortcuts(copilot: boolean) {
  return SHELL_SHORTCUTS.filter(({ id }) => copilot || id !== "toggle_copilot");
}

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] ?? "/";
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery || "/";
}

export function visibleNavGroups(isAdmin: boolean): NavGroup[] {
  return SHELL_NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.adminOnly || isAdmin),
  }));
}

export function visibleNavItems(isAdmin: boolean): NavEntry[] {
  return visibleNavGroups(isAdmin).flatMap((group) => group.items);
}

function isNavPathActive(pathname: string, targetPath: string): boolean {
  const current = normalizePathname(pathname);
  const target = normalizePathname(targetPath);
  if (current === target) return true;
  if (target === "/") return false;
  return current.startsWith(`${target}/`);
}

/** The one entry to highlight: the most specific path the location sits under. */
export function activeNavPath(pathname: string, paths: readonly string[]): string | undefined {
  return paths
    .filter((path) => isNavPathActive(pathname, path))
    .sort((a, b) => b.length - a.length)[0];
}

/** What a page is called, also for someone whose sidebar does not lead there. */
export function routeTitle(
  pathname: string,
  items: readonly { path: string; label: string }[] = visibleNavItems(true),
  fallback = "",
): string {
  return items.find((item) => isNavPathActive(pathname, item.path))?.label ?? fallback;
}
