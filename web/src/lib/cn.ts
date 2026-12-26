import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// 须与 tokens.css、app.css 中 Tailwind 默认值之外的主题键同步，否则 tailwind-merge 会把它们归入错误的冲突组。
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      "font-weight": ["book"],
      text: ["micro", "caption", "body", "heading", "headline", "title", "figure", "hero"],
      shadow: ["control", "app-section", "focus-glow", "popover-glow"],
      spacing: ["titlebar"],
    },
  },
});

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
