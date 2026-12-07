import type { CSSProperties } from "react";

export type LoadingMarkSize = "default" | "small";

const BAR: Record<LoadingMarkSize, { width: number; height: number; gap: number; radius: number }> =
  {
    default: { width: 3, height: 18, gap: 3, radius: 3 },
    small: { width: 2, height: 11, gap: 2, radius: 2 },
  };

const INK = "color-mix(in srgb, var(--primary) 20%, transparent)";

const DELAYS = ["-0.1s", "-0.2s", "-0.3s", "-0.4s"] as const;

type LoadingMarkProps = {
  size?: LoadingMarkSize;
  className?: string;
} & (
  | {
      decorative: true;
      label?: never;
    }
  | {
      decorative?: false;
      label?: string;
    }
);

export function LoadingMark({
  size = "default",
  label = "正在加载",
  decorative = false,
  className,
}: LoadingMarkProps) {
  const bar = BAR[size];
  const shell = ["flex h-full w-full items-center justify-center", className]
    .filter(Boolean)
    .join(" ");
  const bars = (
    <div
      className="flex items-end"
      style={{ color: decorative ? "currentColor" : INK, gap: bar.gap, height: bar.height }}
    >
      {DELAYS.map((delay) => (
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
