import type { ReactNode } from "react";

// 样式须与控制台 ui/badge.tsx 的中性变体保持一致
export function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm bg-pa-surface px-1.5 font-medium text-pa-muted text-xs">
      {children}
    </span>
  );
}
