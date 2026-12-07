import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { cva, type VariantProps } from "class-variance-authority";
import { type ReactElement, useLayoutEffect, useMemo, useRef } from "react";
import { cn } from "#/lib/cn";

const SLIDE_MS = 200;

const toggleGroupVariants = cva("relative text-secondary", {
  defaultVariants: { grow: false, size: "default", surface: false },
  variants: {
    size: {
      small: "h-8 rounded-lg md:h-7 md:rounded-md [&_button]:rounded-lg [&_button]:md:rounded-md",
      default:
        "h-9 rounded-[10px] md:h-8 md:rounded-lg [&_button]:rounded-[10px] [&_button]:md:rounded-lg",
    },
    grow: {
      false: "inline-flex w-fit",
      true: "flex w-full [&_button]:flex-1 [&_button]:basis-0",
    },
    surface: {
      false: "",
      true: "bg-surface-primary",
    },
  },
});

const toggleIndicatorVariants = cva(
  "pointer-events-none absolute top-0 bottom-0 left-0 z-0 bg-trans-5 opacity-0 data-visible:opacity-100 dark:shadow-[inset_0_0_0_1px_var(--trans-2),var(--shadow-control)]",
  {
    defaultVariants: { size: "default" },
    variants: {
      size: {
        small: "rounded-lg md:rounded-md",
        default: "rounded-[10px] md:rounded-lg",
      },
    },
  },
);

function placeIndicator(indicator: HTMLElement, slide: boolean): void {
  const track = indicator.parentElement;
  if (!track) return;
  const pressed = track.querySelector<HTMLElement>('[data-slot="toggle-group-item"][data-pressed]');
  const visible = pressed !== null && pressed.offsetWidth > 0;
  indicator.toggleAttribute("data-visible", visible);
  if (!pressed || !visible) return;
  const base = track.getBoundingClientRect();
  const box = pressed.getBoundingClientRect();
  // 祖先带 transform 缩放时，按布局宽度换算回未缩放的像素。
  const scale = track.offsetWidth === 0 ? 1 : base.width / track.offsetWidth;
  const next = {
    width: `${box.width / scale}px`,
    transform: `translateX(${(box.left - base.left) / scale - track.clientLeft}px)`,
  };
  const previous = { width: indicator.style.width, transform: indicator.style.transform };
  for (const animation of indicator.getAnimations?.() ?? []) animation.cancel();
  indicator.style.width = next.width;
  indicator.style.transform = next.transform;
  const moved = previous.width !== next.width || previous.transform !== next.transform;
  if (
    slide &&
    moved &&
    previous.transform !== "" &&
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    indicator.animate?.([previous, next], { duration: SLIDE_MS, easing: "ease-in-out" });
  }
}

type ToggleGroupProps<Value extends string> = Omit<
  ToggleGroupPrimitive.Props<Value>,
  "value" | "defaultValue" | "multiple" | "onValueChange"
> &
  VariantProps<typeof toggleGroupVariants> & {
    value?: Value | null;
    defaultValue?: Value;
    onValueChange?: (value: Value | undefined) => void;
  };

export function ToggleGroup<Value extends string>({
  className,
  size,
  grow,
  surface,
  children,
  value,
  defaultValue,
  onValueChange,
  ...props
}: ToggleGroupProps<Value>): ReactElement {
  const indicator = useRef<HTMLSpanElement>(null);
  const pressedValues = useMemo(
    () => (value === undefined ? undefined : value === null ? [] : [value]),
    [value],
  );

  useLayoutEffect(() => {
    const element = indicator.current;
    const track = element?.parentElement;
    if (!element || !track) return;
    placeIndicator(element, false);
    const pressed =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(() => placeIndicator(element, true))
        : null;
    pressed?.observe(track, { attributeFilter: ["data-pressed"], subtree: true });
    const resize =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(() => placeIndicator(element, false))
        : null;
    resize?.observe(track);
    return () => {
      pressed?.disconnect();
      resize?.disconnect();
    };
  }, []);

  return (
    <ToggleGroupPrimitive
      className={cn(toggleGroupVariants({ grow, size, surface }), className)}
      data-slot="toggle-group"
      value={pressedValues}
      defaultValue={defaultValue === undefined ? undefined : [defaultValue]}
      onValueChange={([selected]) => onValueChange?.(selected)}
      {...props}
    >
      <span
        aria-hidden="true"
        className={toggleIndicatorVariants({ size })}
        data-slot="toggle-group-indicator"
        ref={indicator}
      />
      {children}
    </ToggleGroupPrimitive>
  );
}

export function ToggleGroupItem({ className, ...props }: TogglePrimitive.Props): ReactElement {
  return (
    <TogglePrimitive
      className={cn(
        "relative z-[1] flex min-w-0 cursor-pointer items-center justify-center whitespace-nowrap px-2.5 pb-px text-center hover:text-gray-stronger focus-visible:outline-none focus-visible:ring-[1.5px] focus-visible:ring-interactive-base data-disabled:pointer-events-none data-disabled:text-disabled data-pressed:text-primary",
        className,
      )}
      data-slot="toggle-group-item"
      {...props}
    />
  );
}
