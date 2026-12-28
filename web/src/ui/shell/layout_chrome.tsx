import type * as React from "react";
import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";
import { ListSearchTarget } from "#/ui/kit/list_controls";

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

const splitPageSlot = createShellSlot<boolean>();
export const useSplitPage = splitPageSlot.useValue;
export const useSetSplitPage = splitPageSlot.usePublish;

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
          <detailCrumbSlot.Provider>
            <splitPageSlot.Provider>{children}</splitPageSlot.Provider>
          </detailCrumbSlot.Provider>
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
  const search = useRef<HTMLInputElement>(null);
  return (
    <div
      className={cn(pageColumn, "flex min-h-0 flex-1 flex-col text-caption", className)}
      data-slot="list-page-body"
    >
      <ListSearchTarget value={search}>{children}</ListSearchTarget>
    </div>
  );
}

export function ListScrollBody({
  children,
  className,
  resetKey,
  bookmark,
}: {
  children: React.ReactNode;
  className?: string;
  /** Only a different result set starts at the top. Remounting would lose keyboard focus. */
  resetKey?: string;
  /** An owning page can restore a list across a detail visit, only for the same filters. */
  bookmark?: React.RefObject<{ key?: string; top: number } | null>;
}): React.ReactElement {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || resetKey === undefined) return;
    const saved = bookmark?.current;
    node.scrollTop = saved?.key === resetKey ? saved.top : 0;
    return () => {
      if (bookmark) bookmark.current = { key: resetKey, top: node.scrollTop };
    };
  }, [resetKey, bookmark]);
  return (
    <div
      ref={body}
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-pt-12 mt-3 pb-8",
        className,
      )}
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
