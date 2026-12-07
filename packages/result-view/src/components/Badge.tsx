import type { ReactNode } from "react";

// 样式须与控制台 ui/badge 的中性变体保持一致
export function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm bg-trans-5 px-1.5 font-book text-secondary text-2xs">
      {children}
    </span>
  );
}
