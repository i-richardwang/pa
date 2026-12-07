import { DiamondIcon, LayersIcon, type LucideProps } from "lucide-react";
import type * as React from "react";
import { cn } from "#/lib/cn";

// 指标与维度在目录、选择器、配置栏和命令面板中统一使用这一对图标；字色由所在位置决定。
const MEMBER_ICON = "size-5 shrink-0 md:size-4";

export function MetricIcon({ className, ...props }: LucideProps): React.ReactElement {
  return <DiamondIcon aria-hidden="true" className={cn(MEMBER_ICON, className)} {...props} />;
}

export function DimensionIcon({ className, ...props }: LucideProps): React.ReactElement {
  return <LayersIcon aria-hidden="true" className={cn(MEMBER_ICON, className)} {...props} />;
}

export function MemberIcon({
  kind,
  ...props
}: LucideProps & { kind: "measure" | "dimension" }): React.ReactElement {
  return kind === "measure" ? <MetricIcon {...props} /> : <DimensionIcon {...props} />;
}
