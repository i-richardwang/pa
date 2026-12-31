import { useResultControls } from "./ResultControls.ts";

export type LoadingMarkSize = "default" | "small";

type LoadingMarkProps = {
  size?: LoadingMarkSize;
  className?: string;
} & ({ decorative: true; label?: never } | { decorative?: false; label?: string });

export function LoadingMark({
  size = "default",
  label = "正在加载",
  decorative = false,
  className,
}: LoadingMarkProps) {
  const { Spinner } = useResultControls();
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "status", "aria-label": label })}
      className={`pa-progress inline-flex items-center justify-center ${size === "small" ? "shrink-0" : "h-full w-full"} ${className ?? ""}`}
      data-slot="loading-mark"
    >
      <Spinner size={size === "small" ? "sm" : "lg"} />
    </span>
  );
}

/** Keep the status available immediately, even when a fast reply skips the visual cue. */
export function ProgressNote({
  children,
  decorative = false,
}: {
  children: string;
  decorative?: boolean;
}) {
  const { Spinner } = useResultControls();
  return (
    <span
      aria-hidden={decorative || undefined}
      role={decorative ? undefined : "status"}
      className="pa-progress inline-flex min-w-0 max-w-full items-center gap-1.5 text-secondary"
    >
      <Spinner size="sm" />
      <span className="truncate">{children}</span>
    </span>
  );
}
