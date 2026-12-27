import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import type * as React from "react";
import { createContext, useCallback, useContext, useLayoutEffect, useState } from "react";
import { cn } from "#/lib/cn";
type ShellSlot<T> = {
  Provider: (props: { children: React.ReactNode }) => React.ReactElement;
  useValue: () => T | null;
  usePublish: (value: T | null) => void;
};

// 写入方只订阅稳定的发布函数，不随自己发布的值重新渲染；外壳在同一次提交、绘制前读到新值。
function createShellSlot<T>(): ShellSlot<T> {
  const ValueContext = createContext<T | null>(null);
  const PublishContext = createContext<(value: T | null) => void>(() => {});

  function Provider({ children }: { children: React.ReactNode }): React.ReactElement {
    const [value, setValue] = useState<T | null>(null);
    const publish = useCallback((next: T | null) => setValue(() => next), []);
    return (
      <PublishContext value={publish}>
        <ValueContext value={value}>{children}</ValueContext>
      </PublishContext>
    );
  }

  function useValue(): T | null {
    return useContext(ValueContext);
  }

  function usePublish(value: T | null): void {
    const publish = useContext(PublishContext);
    useLayoutEffect(() => {
      publish(value);
      return () => publish(null);
    }, [publish, value]);
  }

  return { Provider, useValue, usePublish };
}

const titlebarActionsSlot = createShellSlot<React.ReactNode>();
export const useTitlebarActions = titlebarActionsSlot.useValue;
export const useSetTitlebarActions = titlebarActionsSlot.usePublish;

// 页面自己的标题，如可切换对象的下拉。取代标题栏里的导航名称与面包屑。
const titlebarTitleSlot = createShellSlot<React.ReactNode>();
export const useTitlebarTitle = titlebarTitleSlot.useValue;
export const useSetTitlebarTitle = titlebarTitleSlot.usePublish;

// 页面子模块的文字页签，显示在标题栏标题之后。
const titlebarTabsSlot = createShellSlot<React.ReactNode>();
export const useTitlebarTabs = titlebarTabsSlot.useValue;
export const useSetTitlebarTabs = titlebarTabsSlot.usePublish;

type DetailCrumb = {
  parentHref: string;
  parentLabel: string;
  current: string;
  /** 正文已在显示标题时，让顶栏只保留返回入口。 */
  heading?: React.RefObject<HTMLElement | null>;
  onParentNavigate?: () => void;
};

const detailCrumbSlot = createShellSlot<DetailCrumb>();
export const useDetailCrumb = detailCrumbSlot.useValue;
export const useSetDetailCrumb = detailCrumbSlot.usePublish;

export function ShellChromeProvider({
  children,
}: {
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <titlebarActionsSlot.Provider>
      <titlebarTitleSlot.Provider>
        <titlebarTabsSlot.Provider>
          <detailCrumbSlot.Provider>{children}</detailCrumbSlot.Provider>
        </titlebarTabsSlot.Provider>
      </titlebarTitleSlot.Provider>
    </titlebarActionsSlot.Provider>
  );
}

/** The title, toolbar and scroller take the same inset and cap from their page. */
export const pageColumn = "mx-auto w-full max-w-(--page-width) px-4 @2xl/page:px-6";

export function ListPageBody({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn(pageColumn, "flex min-h-0 flex-1 flex-col text-caption", className)}
      data-slot="list-page-body"
    >
      {children}
    </div>
  );
}

export function ListScrollBody({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn("min-h-0 flex-1 overflow-y-auto overscroll-contain pt-4 pb-8", className)}
      data-slot="list-scroll-body"
    >
      {children}
    </div>
  );
}

/** A document scrolls as a whole, including the tools in its body. */
export function DocumentColumn({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div className={cn(pageColumn, "flex flex-col", className)} data-slot="document-column">
      {children}
    </div>
  );
}

/** Filters and actions share a row until the pane needs the search on its own line. */
export function ListControlBar({
  left,
  right,
}: {
  left?: React.ReactNode;
  right?: React.ReactNode;
}): React.ReactElement | null {
  if (!left && !right) return null;
  return (
    <nav
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 pb-1 @max-2xl/page:justify-start @max-sm/page:gap-x-1 @max-sm/page:[&_[data-slot=select-trigger]]:px-1.5 @max-sm/page:[&_[data-slot=select-trigger]]:gap-1"
      data-slot="list-control-bar"
    >
      {left ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 @max-2xl/page:contents">
          {left}
        </div>
      ) : null}
      {right ? (
        <div className="ml-auto flex min-w-0 items-center gap-2 @max-2xl/page:contents @max-2xl/page:[&>:not([data-slot=list-search])]:ml-auto">
          {right}
        </div>
      ) : null}
    </nav>
  );
}

export function ListControlCategory<T extends string>({
  value,
  onValueChange,
  options,
  "aria-label": ariaLabel = "分类",
}: {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ value: T; label: string }>;
  "aria-label"?: string;
}): React.ReactElement {
  return (
    <Magpie.Select<T>
      variant="quiet"
      aria-label={ariaLabel}
      options={options}
      value={value}
      placeholder={ariaLabel}
      onValueChange={onValueChange}
    />
  );
}

/** When the empty result disappears its button disappears too. Keep the next keystroke
 * in this list's own search, even when a second list is open beside it. */
export function ListReset({
  searched,
  filtered,
  onReset,
}: {
  searched: boolean;
  filtered?: boolean;
  onReset: () => void;
}): React.ReactElement | null {
  if (!searched && !filtered) return null;
  return (
    <Magpie.Button
      variant="secondary"
      onClick={(event) => {
        event.currentTarget
          .closest('[data-slot="list-page-body"]')
          ?.querySelector<HTMLInputElement>('[data-slot="list-search"] input')
          ?.focus({ preventScroll: true });
        onReset();
      }}
    >
      {searched ? (filtered ? "清除搜索和筛选" : "清空搜索") : "清除筛选"}
    </Magpie.Button>
  );
}

export function ListControlSearch({
  searching,
  value,
  onValueChange,
  placeholder = "搜索",
  "aria-label": ariaLabel = "搜索",
}: {
  value: string;
  onValueChange: (value: string) => void;
  searching?: boolean;
  placeholder?: string;
  "aria-label"?: string;
}): React.ReactElement {
  return (
    <div
      data-slot="list-search"
      className="w-[236px] max-w-full @max-2xl/page:order-first @max-2xl/page:basis-full"
    >
      <Magpie.SearchInput
        searching={searching}
        aria-label={ariaLabel}
        value={value}
        placeholder={placeholder}
        onValueChange={onValueChange}
      />
    </div>
  );
}
