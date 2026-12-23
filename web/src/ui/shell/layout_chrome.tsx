import { SearchIcon } from "lucide-react";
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
      className={cn("flex min-h-0 w-full flex-1 flex-col px-4", className)}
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
      className={cn("min-h-0 flex-1 overflow-y-auto pt-5 pb-10", className)}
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
        "mx-auto flex w-full flex-col px-4 md:px-6",
        measure === "wide" ? "max-w-[1180px]" : "max-w-[832px]",
        className,
      )}
      data-slot="document-column"
    >
      {children}
    </div>
  );
}

/**
 * Filters on the left, search on the right. A page with neither shows no bar. On a phone the search
 * has the first row to itself; the filters follow, and what stood beside the search closes their row.
 */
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
      className="flex shrink-0 flex-row items-center justify-between gap-2 rounded-xl border-0.5 border-trans-10 bg-surface-secondary p-2.5 max-md:flex-wrap max-md:justify-start max-md:gap-x-0 max-md:[&_[data-slot=select-trigger]]:gap-1 max-md:[&_[data-slot=select-trigger]]:px-2 max-md:border-0 max-md:bg-transparent max-md:p-0 dark:border-trans-5"
      data-slot="list-control-bar"
    >
      {left ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 max-md:contents">
          {left}
        </div>
      ) : null}
      {right ? (
        <div className="ml-auto flex shrink-0 items-center gap-2 max-md:contents max-md:[&>:not(label)]:ml-auto max-md:[&>label]:order-first max-md:[&>label]:basis-full">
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
    <label
      className={cn(
        "group flex h-10 w-[182px] max-w-full gap-2 rounded-full border border-trans-10 px-3 transition duration-200 ease-in-out md:h-8 md:rounded-lg md:px-2 md:hover:not-has-disabled:border-trans-15",
        "pa-focus-within",
      )}
    >
      <SearchIcon
        aria-hidden="true"
        className="my-auto size-5 shrink-0 text-input-placeholder group-focus-within:text-gray-strong md:size-4"
      />
      <input
        aria-label={ariaLabel}
        autoComplete="off"
        className="w-full min-w-0 bg-transparent pb-0.5 text-primary leading-tight outline-none max-md:text-base placeholder:text-input-placeholder [&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none"
        onChange={(e) => onValueChange(e.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        type="search"
        value={value}
      />
    </label>
  );
}
