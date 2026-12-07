import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import type * as React from "react";
import { cn } from "#/lib/cn";

// 文字页签：无下划线与底色，选中项用主文字色，其余为三级文字色；方向键在页签间移动焦点。
export function TextTabs({ className, ...props }: TabsPrimitive.Root.Props): React.ReactElement {
  return <TabsPrimitive.Root className={className} data-slot="text-tabs" {...props} />;
}

export function TextTabsList({
  className,
  ...props
}: TabsPrimitive.List.Props): React.ReactElement {
  return (
    <TabsPrimitive.List
      className={cn(
        "relative flex h-[68px] shrink-0 items-center space-x-4 px-6 text-lg md:h-titlebar md:px-0 md:text-xs",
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
