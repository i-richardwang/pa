import * as Magpie from "#/ui/primitives/magpie/components/ui/index";
import type * as React from "react";
import { createContext, useCallback, useContext, useLayoutEffect, useState } from "react";
import { cn } from "#/lib/cn";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "#/ui/primitives/select";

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

export function ListPageBody({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "mx-auto flex min-h-0 w-full max-w-[1200px] flex-1 flex-col px-4 text-caption @2xl/page:px-6",
        className,
      )}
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

/** A page read from top to bottom: boards use the full measure, prose the narrow one. */
export function DocumentColumn({
  measure = "wide",
  children,
  className,
}: {
  measure?: "wide" | "prose";
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col px-4 @2xl/page:px-6",
        measure === "wide" ? "max-w-[1200px]" : "max-w-[832px]",
        className,
      )}
      data-slot="document-column"
    >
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
    <Select
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next as T);
      }}
      value={value}
    >
      <SelectTrigger aria-label={ariaLabel} className="w-auto" variant="ghost">
        <SelectValue>
          {options.find((option) => option.value === value)?.label ?? ariaLabel}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" className="min-w-40">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function ListControlSearch({
  value,
  onValueChange,
  placeholder = "搜索",
  "aria-label": ariaLabel = "搜索",
}: {
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  "aria-label"?: string;
}): React.ReactElement {
  return (
    <div
      data-slot="list-search"
      className="w-56 max-w-full @max-2xl/page:order-first @max-2xl/page:basis-full"
    >
      <Magpie.SearchInput
        aria-label={ariaLabel}
        value={value}
        placeholder={placeholder}
        onValueChange={onValueChange}
        className="h-8 @max-2xl/page:h-9"
      />
    </div>
  );
}
