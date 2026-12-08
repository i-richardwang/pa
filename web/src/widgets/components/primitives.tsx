import type { CSSProperties, ReactNode } from "react";

const LOADER_BAR = {
  default: { width: 3, height: 18, gap: 3, radius: 3 },
  small: { width: 2, height: 11, gap: 2, radius: 2 },
} as const;

const LOADER_INK = "color-mix(in srgb, var(--primary) 20%, transparent)";
const LOADER_DELAYS = ["-0.1s", "-0.2s", "-0.3s", "-0.4s"] as const;

export function WidgetActionButton({
  onClick,
  disabled = false,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-trans-15 bg-surface-primary px-2.5 py-1 font-book text-primary text-2xs hover:bg-trans-5 pa-focus disabled:cursor-default disabled:opacity-50 [&_svg]:size-3.5"
    >
      {children}
    </button>
  );
}

export function WidgetLoadingMark({
  size = "default",
  label = "正在加载",
  decorative = false,
  className,
}: {
  size?: "default" | "small";
  label?: string;
  decorative?: boolean;
  className?: string;
}) {
  const bar = LOADER_BAR[size];
  const shell = ["flex h-full w-full items-center justify-center", className]
    .filter(Boolean)
    .join(" ");
  const bars = (
    <div
      className="flex items-end"
      style={{ color: decorative ? "currentColor" : LOADER_INK, gap: bar.gap, height: bar.height }}
    >
      {LOADER_DELAYS.map((delay) => (
        <span
          className="pa-loader-bar"
          key={delay}
          style={
            {
              animationDelay: delay,
              borderRadius: bar.radius,
              height: bar.height,
              width: bar.width,
            } satisfies CSSProperties
          }
        />
      ))}
    </div>
  );

  if (decorative) {
    return (
      <div aria-hidden="true" className={shell} data-slot="loading-mark">
        {bars}
      </div>
    );
  }
  return (
    <div aria-label={label} className={shell} data-slot="loading-mark" role="status">
      {bars}
    </div>
  );
}
