export const SHELL_PATHS = {
  explore: "/explore",
  boards: "/boards",
  units: "/units",
  admin: "/admin",
  chat: "/chat",
  terms: "/terms",
  sources: "/sources",
} as const;

export const ADMIN_PAGES = [
  { key: "users", label: "成员与权限" },
  { key: "packs", label: "数据权限包" },
  { key: "governance", label: "数据与发布" },
  { key: "terms", label: "业务术语管理" },
  { key: "audit", label: "使用记录" },
] as const;
export type AdminSection = (typeof ADMIN_PAGES)[number]["key"];
export function isAdminSection(value: unknown): value is AdminSection {
  return ADMIN_PAGES.some((page) => page.key === value);
}

type ShellRouteKey = keyof typeof SHELL_PATHS | `admin-${AdminSection}`;
type ShellRoutePath = (typeof SHELL_PATHS)[keyof typeof SHELL_PATHS] | `/admin/${AdminSection}`;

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
      {
        key: "chat",
        path: SHELL_PATHS.chat,
        label: "AI 助手",
        icon: "chat",
        keywords: ["对话", "提问"],
      },
      { key: "boards", path: SHELL_PATHS.boards, label: "看板", icon: "boards" },
      {
        key: "explore",
        path: SHELL_PATHS.explore,
        label: "探索",
        icon: "explore",
        keywords: ["分析", "官方视图", "已存视图"],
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

const SECTIONS: readonly NavGroup[] = [
  {
    id: "units",
    label: "参考资料",
    items: [
      { key: "terms", label: "业务术语", path: SHELL_PATHS.terms, icon: "terms" },
      { key: "sources", label: "数据源", path: SHELL_PATHS.sources, icon: "sources" },
    ],
  },
  {
    id: "admin",
    label: "系统管理模块",
    items: ADMIN_PAGES.map(({ key, label }) => ({
      key: `admin-${key}`,
      label,
      path: `/admin/${key}`,
      icon: `admin-${key}`,
      adminOnly: true,
    })),
  },
];

export function navigationSection(pathname: string, isAdmin: boolean): NavGroup | undefined {
  return SECTIONS.find(
    (group) =>
      (isAdmin || group.id !== "admin") &&
      (isNavPathActive(pathname, `/${group.id}`) ||
        group.items.some((item) => isNavPathActive(pathname, item.path))),
  );
}

export function searchablePages(isAdmin: boolean, agentEnabled = false): NavEntry[] {
  return [
    ...visibleNavItems(isAdmin, agentEnabled),
    ...SECTIONS.flatMap((group) => group.items.filter((item) => !item.adminOnly || isAdmin)),
  ];
}

export const COPILOT_KEY = "j";

const SHELL_SHORTCUTS = [
  {
    id: "command_palette",
    keys: ["k"],
    primaryModifier: true,
    withinEditable: true,
    description: "全局搜索",
  },
  {
    id: "toggle_sidebar",
    keys: ["[", "b"],
    primaryModifier: true,
    withinEditable: false,
    description: "收起或展开侧栏",
  },
  {
    id: "toggle_copilot",
    keys: [COPILOT_KEY],
    primaryModifier: true,
    withinEditable: true,
    description: "打开或收起 AI 助手",
  },
  {
    id: "shortcuts_help",
    keys: ["?"],
    primaryModifier: false,
    withinEditable: false,
    description: "快捷键说明",
  },
] as const;

/** The shortcuts that do something here: without a built-in agent, its key stays the browser's. */
export function availableShortcuts(copilot: boolean, narrow: boolean) {
  return SHELL_SHORTCUTS.filter(
    ({ id }) => (copilot || id !== "toggle_copilot") && (!narrow || id !== "toggle_sidebar"),
  );
}

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] ?? "/";
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery || "/";
}

/** Width follows the work on screen. Opening a detail or changing a filter keeps the same column. */
export function pageMeasure(pathname: string) {
  const path = normalizePathname(pathname);
  if (path === SHELL_PATHS.explore || path.startsWith(`${SHELL_PATHS.boards}/`)) return "canvas";
  if (path === SHELL_PATHS.units || path === SHELL_PATHS.boards) return "workspace";
  if (path === SHELL_PATHS.terms || path === SHELL_PATHS.sources) return "reading";
  return "list";
}

function visibleNavGroups(isAdmin: boolean, agentEnabled = false): NavGroup[] {
  return SHELL_NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter(
      (item) => (!item.adminOnly || isAdmin) && (agentEnabled || item.key !== "chat"),
    ),
  }));
}

export function visibleNavItems(isAdmin: boolean, agentEnabled = false): NavEntry[] {
  return visibleNavGroups(isAdmin, agentEnabled).flatMap((group) => group.items);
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
  items: readonly { path: string; label: string }[] = searchablePages(true, true),
  fallback = "",
): string {
  const path = activeNavPath(
    pathname,
    items.map((item) => item.path),
  );
  return items.find((item) => item.path === path)?.label ?? fallback;
}
