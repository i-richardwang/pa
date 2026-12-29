import { Loader } from "lucide-react";
import { type ComponentType, createContext, useContext } from "react";

export type LoadingMarkSize = "default" | "small";
type SpinnerProps = { size: "sm" | "lg" };

/** The console lends its own spinner. A standalone card needs no console styles or providers. */
export const CardSpinner = createContext<ComponentType<SpinnerProps>>(function WidgetSpinner({
  size,
}) {
  return (
    <Loader
      aria-hidden="true"
      className={size === "sm" ? "size-3 animate-spin" : "size-5 animate-spin"}
    />
  );
});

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
  const Spinner = useContext(CardSpinner);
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
  const Spinner = useContext(CardSpinner);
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
