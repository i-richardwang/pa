import { Toggle as TogglePrimitive } from "@base-ui/react/toggle";
import { ToggleGroup as ToggleGroupPrimitive } from "@base-ui/react/toggle-group";
import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "#/lib/cn";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function sameToggleValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  return a.every((entry, index) => Object.is(entry, b[index]));
}

export function ToggleGroup({
  className,
  columns,
  bordered = false,
  children,
  value,
  ...props
}: ToggleGroupPrimitive.Props & { columns: number; bordered?: boolean }): ReactElement {
  const track = useRef<HTMLDivElement>(null);
  // Base UI ToggleGroup 在 layout effect 中以 Object.is 比较 value，按值稳定引用以兼容内联数组。
  const valueRef = useRef(value);
  if (!sameToggleValue(valueRef.current, value)) {
    valueRef.current = value;
  }
  const [slider, setSlider] = useState<{ width: number; offset: number; animate: boolean }>();

  useIsomorphicLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    const measure = () => {
      const pressed = element.querySelector<HTMLElement>(
        '[data-slot="toggle-group-item"][data-pressed]',
      );
      if (!pressed) return setSlider(undefined);
      const box = pressed.getBoundingClientRect();
      const base = element.getBoundingClientRect();
      setSlider((previous) => ({
        animate: previous !== undefined,
        offset: box.x - base.x,
        width: box.width,
      }));
    };
    measure();

    const attributes =
      typeof MutationObserver !== "undefined" ? new MutationObserver(measure) : null;
    attributes?.observe(element, { attributeFilter: ["data-pressed"], subtree: true });
    const size = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    size?.observe(element);
    return () => {
      attributes?.disconnect();
      size?.disconnect();
    };
  }, []);

  return (
    <ToggleGroupPrimitive
      className={cn(
        "group/toggle relative grid rounded-md",
        bordered && "border border-pa-line px-0.5",
        className,
      )}
      data-bordered={bordered ? "" : undefined}
      data-slot="toggle-group"
      ref={track}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
      value={valueRef.current}
      {...props}
    >
      {slider ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute left-0 bg-pa-selected",
            bordered ? "top-0.5 bottom-0.5 rounded-sm" : "top-0 bottom-0 rounded-md",
            slider.animate && "transition-transform duration-250 ease-in-out",
          )}
          data-slot="toggle-group-slider"
          style={{ transform: `translateX(${slider.offset}px)`, width: slider.width }}
        />
      ) : null}
      {children}
    </ToggleGroupPrimitive>
  );
}

export function ToggleGroupItem({ className, ...props }: TogglePrimitive.Props): ReactElement {
  return (
    <TogglePrimitive
      className={cn(
        "pa-focus relative flex h-8 cursor-pointer items-center justify-center rounded-md group-data-bordered/toggle:rounded-sm text-sm text-pa-muted transition-colors duration-300 hover:text-pa-fg-soft data-disabled:cursor-not-allowed data-disabled:text-pa-disabled-fg data-disabled:hover:text-pa-disabled-fg data-pressed:font-medium data-pressed:text-pa-fg",
        className,
      )}
      data-slot="toggle-group-item"
      {...props}
    />
  );
}
