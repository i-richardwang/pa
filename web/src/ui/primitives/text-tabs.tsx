import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import type * as React from "react";
import { useId, useMemo } from "react";
import { cn } from "#/lib/cn";

// 文字页签：无下划线与底色，选中项用主文字色，其余为三级文字色；方向键在页签间移动焦点。
export function TextTabs({ className, ...props }: TabsPrimitive.Root.Props): React.ReactElement {
  return <TabsPrimitive.Root className={className} data-slot="text-tabs" {...props} />;
}

// panel 用于浮层或右栏的页签行；titlebar 用于标题栏，字号随标题，窄屏下由外层横向滚动，末尾留出渐隐区。
export function TextTabsList({
  className,
  placement = "panel",
  ...props
}: TabsPrimitive.List.Props & { placement?: "panel" | "titlebar" }): React.ReactElement {
  return (
    <TabsPrimitive.List
      className={cn(
        placement === "titlebar"
          ? "relative flex h-titlebar w-max shrink-0 items-center space-x-4 px-0.5 text-sm max-md:pr-4 md:text-xs"
          : "relative flex h-[68px] shrink-0 items-center space-x-4 px-6 text-lg md:h-titlebar md:px-0 md:text-xs",
        className,
      )}
      data-slot="text-tabs-list"
      {...props}
    />
  );
}

export function TextTab({ className, ...props }: TabsPrimitive.Tab.Props): React.ReactElement {
  return (
    <TabsPrimitive.Tab
      className={cn(
        "cursor-pointer rounded-sm font-book text-tertiary outline-none hover:text-gray-stronger focus-visible:ring-[1.5px] focus-visible:ring-interactive-base data-active:text-primary data-disabled:cursor-default data-disabled:text-disabled",
        className,
      )}
      data-slot="text-tab"
      {...props}
    />
  );
}

export function TextTabsPanel({
  className,
  ...props
}: TabsPrimitive.Panel.Props): React.ReactElement {
  return (
    <TabsPrimitive.Panel
      className={cn("outline-none", className)}
      data-slot="text-tabs-panel"
      {...props}
    />
  );
}

/**
 * 页签在标题栏、内容在页面主体时两者不在同一棵子树，用同一组 id 关联 tab 与 tabpanel：
 * tabProps 展开到每个 TextTab，panelProps 展开到承载当前内容的元素。
 */
export function useDetachedTabs<T extends string>(
  active: T,
): {
  tabProps: (value: T) => { id: string; "aria-controls": string | undefined };
  panelProps: { id: string; role: "tabpanel"; "aria-labelledby": string; tabIndex: number };
} {
  const base = useId();
  return useMemo(() => {
    const tabId = (value: T) => `${base}-tab-${value}`;
    const panelId = `${base}-panel`;
    return {
      tabProps: (value: T) => ({
        id: tabId(value),
        "aria-controls": value === active ? panelId : undefined,
      }),
      panelProps: { id: panelId, role: "tabpanel", "aria-labelledby": tabId(active), tabIndex: 0 },
    };
  }, [active, base]);
}
