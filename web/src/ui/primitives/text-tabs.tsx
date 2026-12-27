import type * as React from "react";
import { useId, useMemo } from "react";
import { cn } from "#/lib/cn";
import * as Magpie from "./magpie/components/ui/index";

export function TextTabs<T extends string>({
  value,
  onValueChange,
  children,
}: {
  value: T;
  onValueChange: (value: T) => void;
  children: React.ReactNode;
}) {
  return (
    <Magpie.Tabs value={value} onValueChange={(next) => onValueChange(next as T)}>
      {children}
    </Magpie.Tabs>
  );
}

export function TextTabsList({
  className,
  placement = "panel",
  ...props
}: React.ComponentProps<typeof Magpie.TabsList> & {
  placement?: "titlebar" | "panel";
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 items-center", className)} data-tabs={placement}>
      <Magpie.TabsList {...props} />
    </div>
  );
}
export const TextTab = Magpie.Tab;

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
