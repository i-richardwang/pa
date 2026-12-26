import type { Role } from "@pa/server/console-protocol";
import {
  ChevronDownIcon,
  KeyboardIcon,
  KeyRoundIcon,
  LogOutIcon,
  SettingsIcon,
  UserIcon,
} from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";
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
import { NavIcon } from "./nav_icon.tsx";
import { activeNavPath, visibleNavGroups } from "./navigation.ts";
import { ThemeSwitcher } from "./view_chrome.tsx";

export type ShellUser = {
  name?: string;
  email: string;
  role?: Role;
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

export function buildNavMainGroups(isAdmin: boolean): NavMainGroup[] {
  return visibleNavGroups(isAdmin).map((group) => ({
    id: group.id,
    label: group.label,
    items: group.items.map((item) => ({
      key: item.key,
      path: item.path,
      title: item.label,
      icon: <NavIcon name={item.icon} />,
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
};

function NavWorkspace({
  user,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  onOpenShortcuts,
  onSignOut,
}: NavWorkspaceProps): React.ReactElement {
  const displayName = displayNameOf(user);
  const avatarText = initialsOf(user);
  const hasSecondaryActions = Boolean(
    onOpenAccount || onOpenKeys || onOpenSettings || onOpenShortcuts,
  );

  return (
    <Menu>
      <MenuTrigger className="pa-focus flex w-min max-w-full cursor-pointer items-center rounded-xl text-left data-popup-open:bg-trans-5 max-md:-m-1.5 max-md:max-w-[calc(100%+(--spacing(3)))] max-md:p-1.5 md:rounded-lg md:p-1.5 md:hover:bg-trans-5">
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
      <MenuPopup align="start" side="bottom" sideOffset={6} width="medium">
        <div className="flex min-w-0 flex-col gap-0.5 px-3 pt-2 pb-1 md:px-2.5 md:pt-1.5 md:pb-0.5">
          <span className="font-book text-primary text-sm leading-5 [overflow-wrap:anywhere] md:text-xs">
            {displayName}
          </span>
          <span className="text-tertiary text-xs leading-4 [overflow-wrap:anywhere] md:text-2xs">
            {user.email}
          </span>
        </div>
        {hasSecondaryActions ? (
          <PopupSection>
            {onOpenAccount ? (
              <MenuItem onClick={onOpenAccount}>
                <UserIcon />
                账户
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
          <div className="flex min-h-10 items-center justify-between gap-3 pr-1.5 pl-3 md:min-h-8 md:pr-0.5 md:pl-2.5">
            <span className="text-secondary">外观</span>
            <ThemeSwitcher />
          </div>
        </PopupSection>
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
  const { setOpenMobile } = useSidebar();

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
    setOpenMobile(false);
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
                      {item.icon ? (
                        <span className="mr-0.5 flex size-8 shrink-0 items-center justify-center">
                          {item.icon}
                        </span>
                      ) : (
                        <span aria-hidden="true" className="w-2 shrink-0" />
                      )}
                      <span className="truncate" title={item.title}>
                        {item.title}
                      </span>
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
  ...props
}: AppSidebarProps): React.ReactElement {
  const isAdmin = user.isAdmin ?? user.role === "admin";
  const resolvedGroups = groups ?? buildNavMainGroups(isAdmin);
  const { setOpenMobile } = useSidebar();
  // On a phone the sidebar covers the page, so it makes way for whatever is opened from it.
  const leaveTo = (open: () => void) => () => {
    setOpenMobile(false);
    open();
  };

  return (
    <Sidebar {...props}>
      <SidebarHeader>
        <div className="flex items-center gap-0.5">
          <div className="min-w-0 flex-1">
            <NavWorkspace
              onOpenAccount={onOpenAccount && leaveTo(onOpenAccount)}
              onOpenKeys={onOpenKeys && leaveTo(onOpenKeys)}
              onOpenSettings={onOpenSettings && leaveTo(onOpenSettings)}
              onOpenShortcuts={onOpenShortcuts && leaveTo(onOpenShortcuts)}
              onSignOut={onSignOut}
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
            <SidebarSearchButton
              className="max-md:hidden"
              onClick={onOpenSearch}
              title="全局搜索"
            />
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
        <div className="px-4 pt-2 pb-4 text-2xs text-tertiary tabular-nums md:px-3.5 md:pb-2.5">
          数据截至 {watermark}
        </div>
      ) : null}
    </Sidebar>
  );
}
