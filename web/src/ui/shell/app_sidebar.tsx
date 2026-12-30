import type { Role } from "@pa/server/console-protocol";
import { KeyboardIcon, KeyRoundIcon, LogOutIcon, SettingsIcon, UserIcon } from "lucide-react";
import type * as React from "react";
import { PRODUCT_NAME } from "#/lib/page_title";
import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import { itemIcon, type PaletteSources } from "./palette_item";
import { NavIcon } from "./nav_icon.tsx";
import { activeNavPath, navigationSection, SHELL_PATHS, visibleNavItems } from "./navigation.ts";
import { ProductIcon } from "./product_icon.tsx";
import { ThemeSwitcher } from "./view_chrome.tsx";

export type ShellUser = {
  name?: string;
  email: string;
  role?: Role;
  isAdmin?: boolean;
};

export function ProductMark(): React.ReactElement {
  return (
    <span className="inline-flex items-center gap-2 text-heading font-medium tracking-[-0.01em]">
      <ProductIcon className="size-6 shrink-0" />
      {PRODUCT_NAME}
    </span>
  );
}

function SidebarLogo({ onNavigate }: Pick<AppSidebarProps, "onNavigate">): React.ReactElement {
  const { close } = Magpie.useSidebarPlace();
  return (
    <a
      aria-label={`${PRODUCT_NAME} 首页`}
      className="inline-flex min-w-0 items-center rounded-md text-ink transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      href={SHELL_PATHS.boards}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        onNavigate(SHELL_PATHS.boards);
        close();
      }}
    >
      <ProductMark />
    </a>
  );
}

type AppSidebarProps = {
  workspaceMin?: number;
  recent?: PaletteSources["boards"];
  watermark?: string;
  pathname: string;
  chatHref?: string;
  user: ShellUser;
  onNavigate: (path: string) => void;
  onOpenSearch: () => void;
  onOpenAccount?: () => void;
  onOpenKeys?: () => void;
  onOpenSettings?: () => void;
  onOpenShortcuts: () => void;
  onSignOut: () => void;
};

function Account({
  user,
  onOpenAccount,
  onOpenKeys,
  onOpenSettings,
  onOpenShortcuts,
  onSignOut,
}: AppSidebarProps) {
  const name = user.name?.trim() || user.email.split("@")[0] || user.email;
  return (
    <Magpie.SidebarAccount name={name} detail={user.email !== name ? user.email : undefined}>
      {onOpenAccount && (
        <Magpie.MenuItem icon={<UserIcon />} onClick={onOpenAccount}>
          账户
        </Magpie.MenuItem>
      )}
      {onOpenKeys && (
        <Magpie.MenuItem icon={<KeyRoundIcon />} onClick={onOpenKeys}>
          API 密钥
        </Magpie.MenuItem>
      )}
      {onOpenSettings && (
        <Magpie.MenuItem icon={<SettingsIcon />} onClick={onOpenSettings}>
          设置
        </Magpie.MenuItem>
      )}
      <Magpie.MenuItem icon={<KeyboardIcon />} onClick={onOpenShortcuts}>
        快捷键
      </Magpie.MenuItem>
      <ThemeSwitcher />
      <Magpie.MenuSeparator />
      <Magpie.MenuItem icon={<LogOutIcon />} onClick={onSignOut}>
        退出登录
      </Magpie.MenuItem>
    </Magpie.SidebarAccount>
  );
}

function Places({ user, recent, pathname, onNavigate, chatHref }: AppSidebarProps) {
  const { close } = Magpie.useSidebarPlace();
  const isAdmin = user.isAdmin ?? user.role === "admin";
  const items = visibleNavItems(isAdmin, !!chatHref);
  const section = navigationSection(pathname, isAdmin);
  const boards = (recent ?? []).map((board) => ({
    path: `/boards/${encodeURIComponent(board.id)}`,
    title: board.title,
    icon: itemIcon({ kind: "board", ...board }),
  }));
  const current = activeNavPath(
    pathname,
    [...items, ...(section?.items ?? []), ...boards].map((item) => item.path),
  );
  const follow = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    onNavigate(event.currentTarget.pathname);
    close();
  };
  return (
    <>
      {items.map(({ key, icon, label, path }) => (
        <Magpie.NavLink
          key={key}
          current={current === path}
          href={key === "chat" ? chatHref : path}
          icon={<NavIcon name={icon} />}
          onClick={follow}
        >
          {label}
        </Magpie.NavLink>
      ))}
      {section && (
        <section aria-label={section.label} className="mt-4 flex flex-col gap-0.5">
          <h2 className="px-2.5 pb-1.5 text-micro text-ink-2 in-[[data-sidebar=collapsed]_.cromma-shell-column]:hidden">
            {section.label}
          </h2>
          {section.items.map(({ key, icon, label, path }) => (
            <Magpie.NavLink
              key={key}
              current={current === path}
              href={path}
              icon={<NavIcon name={icon} />}
              onClick={follow}
            >
              {label}
            </Magpie.NavLink>
          ))}
        </section>
      )}
      {boards.length > 0 && (
        <div className="mt-5 flex flex-col gap-0.5 in-[[data-sidebar=collapsed]_.cromma-shell-column]:hidden">
          <h2 className="px-2.5 pb-1.5 text-micro text-ink-2">最近更新的看板</h2>
          {boards.map(({ path, title, icon }) => (
            <Magpie.NavLink
              key={path}
              current={current === path}
              href={path}
              icon={icon}
              onClick={follow}
            >
              {title}
            </Magpie.NavLink>
          ))}
        </div>
      )}
    </>
  );
}

export function AppSidebar(props: AppSidebarProps): React.ReactElement {
  return (
    <Magpie.Sidebar
      workspaceMin={props.workspaceMin}
      logo={<SidebarLogo onNavigate={props.onNavigate} />}
      search={<Magpie.SidebarSearch label="全局搜索" onClick={props.onOpenSearch} />}
      foot={
        props.watermark && (
          <div className="px-2.5 pb-1 text-micro text-ink-2 tabular-nums in-[[data-sidebar=collapsed]_.cromma-shell-column]:hidden">
            数据源最晚期 {props.watermark}
          </div>
        )
      }
      account={<Account {...props} />}
    >
      <Places {...props} />
    </Magpie.Sidebar>
  );
}
