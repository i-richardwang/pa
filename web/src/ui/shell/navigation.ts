export const SHELL_PATHS = {
  studio: "/studio",
  boards: "/boards",
  units: "/units",
  admin: "/admin",
} as const;

type ShellRouteKey = keyof typeof SHELL_PATHS;
type ShellRoutePath = (typeof SHELL_PATHS)[ShellRouteKey];

export type NavIconName = ShellRouteKey;

type NavEntry = {
  key: ShellRouteKey;
  path: ShellRoutePath;
  label: string;
  icon: NavIconName;
  adminOnly?: boolean;
};

type NavGroup = {
  id: string;
  label: string;
  adminOnly: boolean;
  items: readonly NavEntry[];
};

const SHELL_NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "workspace",
    label: "",
    adminOnly: false,
    items: [
      { key: "studio", path: SHELL_PATHS.studio, label: "工作台", icon: "studio" },
      { key: "boards", path: SHELL_PATHS.boards, label: "画布", icon: "boards" },
      { key: "units", path: SHELL_PATHS.units, label: "积木库", icon: "units" },
    ],
  },
  {
    id: "admin",
    label: "管理",
    adminOnly: true,
    items: [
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

export const SHELL_SHORTCUTS = [
  {
    id: "command_palette",
    key: "k",
    primaryModifier: true,
    withinEditable: true,
    description: "全局搜索",
  },
  {
    id: "toggle_sidebar",
    key: "[",
    primaryModifier: false,
    withinEditable: false,
    description: "收起 / 展开侧栏",
  },
  {
    id: "toggle_sidebar_mod",
    key: ".",
    primaryModifier: true,
    withinEditable: false,
    description: "收起 / 展开侧栏（备选）",
  },
  {
    id: "shortcuts_help",
    key: "?",
    primaryModifier: false,
    withinEditable: false,
    description: "打开快捷键说明",
  },
] as const;

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] ?? "/";
  if (withoutQuery.length > 1 && withoutQuery.endsWith("/")) {
    return withoutQuery.slice(0, -1);
  }
  return withoutQuery || "/";
}

export function visibleNavGroups(isAdmin: boolean): NavGroup[] {
  return SHELL_NAV_GROUPS.filter((group) => !group.adminOnly || isAdmin).map((group) => ({
    ...group,
    items: group.items.filter((item) => !item.adminOnly || isAdmin),
  }));
}

export function visibleNavItems(isAdmin: boolean): NavEntry[] {
  return visibleNavGroups(isAdmin).flatMap((group) => group.items);
}

export function isNavPathActive(pathname: string, targetPath: string): boolean {
  const current = normalizePathname(pathname);
  const target = normalizePathname(targetPath);
  if (current === target) return true;
  if (target === "/") return false;
  return current.startsWith(`${target}/`);
}

function matchNavEntry(pathname: string, isAdmin = true): NavEntry | undefined {
  return visibleNavItems(isAdmin).find((entry) => isNavPathActive(pathname, entry.path));
}

export function resolveNavPath(pathname: string, isAdmin: boolean): ShellRoutePath {
  const matched = matchNavEntry(pathname, isAdmin);
  return matched ? matched.path : SHELL_PATHS.studio;
}

export function routeTitle(
  pathname: string,
  items: readonly { path: string; label: string }[],
  fallback = "工作台",
): string {
  return items.find((item) => isNavPathActive(pathname, item.path))?.label ?? fallback;
}
