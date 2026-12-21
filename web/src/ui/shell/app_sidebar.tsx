import type { ThemePreference } from "@pa/result-view";
import {
  BlocksIcon,
  ChevronDownIcon,
  KeyboardIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  SettingsIcon,
  SparklesIcon,
  UserIcon,
} from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { Avatar } from "#/ui/primitives/avatar";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "#/ui/primitives/menu";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSearchButton,
  SidebarTrigger,
  useSidebar,
} from "#/ui/primitives/sidebar";
import { PopupSection } from "#/ui/primitives/surface";
import { activeNavPath, type NavIconName, visibleNavGroups } from "./navigation.ts";
import { ThemeSwitcher } from "./view_chrome.tsx";

export type ShellUser = {
  name?: string;
  email: string;
  role?: "viewer" | "analyst" | "admin";
  isAdmin?: boolean;
};

type NavMainItem = {
  key: string;
  path: string;
  title: string;
  icon?: React.ReactNode;
};

export type NavMainGroup = {
  id?: string;
  label: string;
  items: readonly NavMainItem[];
};

function navIconFor(icon: NavIconName): React.ReactElement {
  switch (icon) {
    case "studio":
      return <SparklesIcon />;
    case "boards":
      return <LayoutDashboardIcon />;
    case "units":
      return <BlocksIcon />;
    case "admin":
      return <SettingsIcon />;
  }
}

export function buildNavMainGroups(isAdmin: boolean): NavMainGroup[] {
  return visibleNavGroups(isAdmin).map((group) => ({
    id: group.id,
    label: group.label,
    items: group.items.map((item) => ({
      key: item.key,
      path: item.path,
      title: item.label,
      icon: navIconFor(item.icon),
    })),
  }));
}

function displayNameOf(user: ShellUser): string {
  const trimmed = user.name?.trim();
  if (trimmed) return trimmed;
  return user.email.split("@")[0] || user.email;
}

function initialsOf(user: ShellUser): string {
  return displayNameOf(user).slice(0, 1).toUpperCase();
}

type NavWorkspaceProps = {
  user: ShellUser;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  onOpenShortcuts?: () => void;
  onSignOut: () => void;
  theme?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
};

function NavWorkspace({
  user,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  onOpenShortcuts,
  onSignOut,
  theme,
  onThemeChange,
}: NavWorkspaceProps): React.ReactElement {
  const displayName = displayNameOf(user);
  const avatarText = initialsOf(user);
  const hasSecondaryActions = Boolean(
    onOpenAccount || onOpenKeys || onOpenSettings || onOpenShortcuts,
  );

  return (
    <Menu>
      <MenuTrigger className="pa-focus flex w-min max-w-full cursor-pointer items-center rounded-xl text-left data-popup-open:bg-trans-5 md:rounded-lg md:p-1.5 md:hover:bg-trans-5">
        <span className="flex min-w-0 items-center gap-3.5 md:gap-2">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center overflow-hidden rounded-lg border border-trans-blue bg-blue-weaker md:size-6 md:rounded-[5px]"
          >
            <span className="m-auto pb-px font-book text-blue-strong text-sm leading-normal opacity-70 md:text-3xs dark:text-blue-base">
              {avatarText}
            </span>
          </span>
          <span className="flex-1 truncate pb-px font-medium text-lg text-primary md:text-xs">
            {displayName}
          </span>
        </span>
        <ChevronDownIcon
          className="ml-1.5 size-4 shrink-0 text-tertiary md:ml-1 md:size-3"
          strokeWidth={2}
        />
      </MenuTrigger>
      <MenuPopup align="start" side="bottom" sideOffset={6} width="flexible">
        <div className="mb-0.5 flex items-center gap-2.5 rounded-md px-3 py-2">
          <Avatar shape="square" size="xs" tone="accent">
            {avatarText}
          </Avatar>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate font-book text-primary text-xs">{displayName}</div>
            <div className="truncate text-3xs text-gray-stronger">{user.email}</div>
          </div>
        </div>
        <PopupSection label="外观">
          <div className="px-1.5 py-1">
            <ThemeSwitcher compact onValueChange={onThemeChange} value={theme} />
          </div>
        </PopupSection>
        {hasSecondaryActions ? (
          <PopupSection>
            {onOpenAccount ? (
              <MenuItem onClick={onOpenAccount}>
                <UserIcon />
                账户信息
              </MenuItem>
            ) : null}
            {onOpenKeys ? (
              <MenuItem onClick={onOpenKeys}>
                <KeyRoundIcon />
                API 密钥
              </MenuItem>
            ) : null}
            {onOpenSettings ? (
              <MenuItem onClick={onOpenSettings}>
                <SettingsIcon />
                设置
              </MenuItem>
            ) : null}
            {onOpenShortcuts ? (
              <MenuItem onClick={onOpenShortcuts}>
                <KeyboardIcon />
                快捷键
              </MenuItem>
            ) : null}
          </PopupSection>
        ) : null}
        <PopupSection>
          <MenuItem onClick={onSignOut}>
            <LogOutIcon />
            退出登录
          </MenuItem>
        </PopupSection>
      </MenuPopup>
    </Menu>
  );
}

function NavMain({
  groups,
  pathname,
  onNavigate,
}: {
  groups: readonly NavMainGroup[];
  pathname: string;
  onNavigate: (path: string) => void;
}): React.ReactElement {
  const { isMobile, setOpenMobile } = useSidebar();

  function handleNavigate(event: React.MouseEvent<HTMLAnchorElement>, path: string): void {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    onNavigate(path);
    if (isMobile) setOpenMobile(false);
  }

  const activePath = activeNavPath(
    pathname,
    groups.flatMap((group) => group.items.map((item) => item.path)),
  );

  return (
    <>
      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <SidebarGroup key={group.id ?? (group.label || "primary")}>
            {group.label ? <SidebarGroupLabel>{group.label}</SidebarGroupLabel> : null}
            <SidebarMenu>
              {group.items.map((item) => {
                const active = item.path === activePath;
                return (
                  <SidebarMenuItem key={item.key}>
                    <SidebarMenuButton
                      aria-current={active ? "page" : undefined}
                      isActive={active}
                      render={
                        <a href={item.path} onClick={(event) => handleNavigate(event, item.path)} />
                      }
                    >
                      <span className="mr-0.5 flex size-8 shrink-0 items-center justify-center [&_svg]:size-4">
                        {item.icon}
                      </span>
                      <span className="truncate">{item.title}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ),
      )}
    </>
  );
}

type AppSidebarProps = React.ComponentProps<typeof Sidebar> & {
  recent?: readonly { id: string; title: string }[];
  watermark?: string;
  groups?: readonly NavMainGroup[];
  pathname: string;
  user: ShellUser;
  onNavigate: (path: string) => void;
  onOpenSearch: () => void;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  onOpenShortcuts?: () => void;
  onSignOut: () => void;
  theme?: ThemePreference;
  onThemeChange?: (theme: ThemePreference) => void;
};

export function AppSidebar({
  recent,
  watermark,
  groups,
  pathname,
  user,
  onNavigate,
  onOpenSearch,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  onOpenShortcuts,
  onSignOut,
  theme,
  onThemeChange,
  ...props
}: AppSidebarProps): React.ReactElement {
  const isAdmin = user.isAdmin ?? user.role === "admin";
  const resolvedGroups = groups ?? buildNavMainGroups(isAdmin);

  return (
    <Sidebar {...props}>
      <SidebarHeader>
        <div className="flex items-center gap-0.5">
          <div className="min-w-0 flex-1">
            <NavWorkspace
              onOpenAccount={onOpenAccount}
              onOpenKeys={onOpenKeys}
              onOpenSettings={onOpenSettings}
              onOpenShortcuts={onOpenShortcuts}
              onSignOut={onSignOut}
              onThemeChange={onThemeChange}
              theme={theme}
              user={user}
            />
          </div>
          <div className="flex shrink-0 items-center">
            <div
              className={cn(
                "transition-opacity duration-150",
                "opacity-100 md:opacity-0",
                "md:group-hover/sidebar-inner:opacity-100",
                "has-[:focus-visible]:opacity-100",
              )}
            >
              <SidebarTrigger title="收起侧栏" />
            </div>
            <SidebarSearchButton onClick={onOpenSearch} title="全局搜索" />
          </div>
        </div>
      </SidebarHeader>
      <SidebarContent>
        <NavMain
          groups={
            recent?.length
              ? [
                  ...resolvedGroups,
                  {
                    label: "最近看板",
                    items: recent.map((b) => ({
                      key: b.id,
                      path: `/boards/${encodeURIComponent(b.id)}`,
                      title: b.title,
                      icon: <LayoutDashboardIcon />,
                    })),
                  },
                ]
              : resolvedGroups
          }
          onNavigate={onNavigate}
          pathname={pathname}
        />
      </SidebarContent>
      {watermark ? (
        <div className="mx-3 mb-4 rounded-full bg-trans-5 px-3 py-2 text-2xs text-secondary tabular-nums">
          最新截止期 · {watermark}
        </div>
      ) : null}
    </Sidebar>
  );
}
