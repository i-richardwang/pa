import { Select as SelectPrimitive } from "@base-ui/react/select";
import { cva, type VariantProps } from "class-variance-authority";
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { useRef } from "react";
import type * as React from "react";
import { cn } from "#/lib/cn";
import {
  POPUP_LIST_PADDING,
  POPUP_MOTION,
  POPUP_ROW,
  POPUP_SURFACE,
  POPUP_WIDTH,
} from "#/ui/primitives/surface";

function sameShallowRecord(a: object, b: object): boolean {
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.is(left[key], right[key]))
  );
}

function sameSelectItems(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length &&
      a.every((item, i) => {
        const other = b[i];
        return (
          Object.is(item, other) ||
          (item !== null &&
            other !== null &&
            typeof item === "object" &&
            typeof other === "object" &&
            sameShallowRecord(item, other))
        );
      })
    );
  }
  return sameShallowRecord(a, b);
}

// Base UI Select.Root 在 layout effect 中以 Object.is 比较 items，按值稳定引用以兼容内联数组与对象。
export function Select<Value, Multiple extends boolean | undefined = false>({
  items,
  ...props
}: SelectPrimitive.Root.Props<Value, Multiple>): React.ReactElement {
  const itemsRef = useRef(items);
  if (!sameSelectItems(itemsRef.current, items)) {
    itemsRef.current = items;
  }
  return <SelectPrimitive.Root {...props} items={itemsRef.current} />;
}

const CONTROL_FOCUS =
  "focus-visible:border focus-visible:border-interactive-base focus-visible:shadow-focus-glow hover:focus-visible:border-interactive-base! has-focus-visible:border-interactive-base! has-focus-visible:shadow-focus-glow";

const selectTriggerVariants = cva(
  cn(
    "group relative flex w-full min-w-0 items-center justify-start border text-left text-primary outline-none transition duration-(--duration-fast) ease-standard cursor-pointer aria-invalid:border-negative data-disabled:cursor-default data-disabled:text-disabled data-disabled:active:opacity-100 data-disabled:[&_svg]:text-disabled [&_svg]:pointer-events-none [&_svg]:shrink-0",
    CONTROL_FOCUS,
  ),
  {
    defaultVariants: {
      size: "default",
      variant: "outline",
    },
    variants: {
      size: {
        sm: "min-h-7 gap-1.5 rounded-full px-2.5 text-caption pointer-coarse:min-h-9",
        default: "min-h-8 gap-2 rounded-full px-3 text-caption pointer-coarse:min-h-10",

        field: "min-h-9 gap-2 rounded-full px-3 bg-field shadow-none! pointer-coarse:min-h-10",
      },
      variant: {
        outline:
          "border-trans-10 bg-surface-control shadow-control not-data-disabled:hover:border-trans-15 not-data-disabled:hover:bg-surface-control-hover dark:border-trans-5 dark:not-data-disabled:hover:border-trans-10",
        ghost:
          "border-transparent bg-transparent not-data-disabled:hover:bg-trans-5 data-popup-open:bg-trans-5",
        // 透视行列等已选取值的轴位：无边框，取值用强调色。
        highlight:
          "border-transparent bg-transparent not-data-disabled:hover:bg-trans-5 data-popup-open:bg-trans-5 [&_[data-slot=select-button-value]]:text-highlight",
      },
    },
  },
);

const selectTriggerIconClassName = "size-3 shrink-0 text-tertiary print:hidden";

export function SelectTrigger({
  className,
  size = "default",
  variant,
  label,
  children,
  ...props
}: SelectPrimitive.Trigger.Props &
  VariantProps<typeof selectTriggerVariants> & {
    label?: React.ReactNode;
  }): React.ReactElement {
  const trigger = (
    <SelectPrimitive.Trigger
      aria-label={typeof label === "string" ? label : undefined}
      className={cn(
        selectTriggerVariants({ size: label == null ? size : "field", variant }),
        className,
      )}
      data-slot="select-trigger"
      {...props}
    >
      <span className="flex min-w-0 grow items-center" data-slot="select-trigger-value">
        {children}
      </span>
      <SelectPrimitive.Icon data-slot="select-icon">
        <ChevronsUpDownIcon className={selectTriggerIconClassName} />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
  if (label == null) return trigger;
  return (
    <div className="cromma-field">
      <span className="cromma-field-label" data-slot="select-trigger-label">
        {label}
      </span>
      {trigger}
    </div>
  );
}

export function SelectValue({
  className,
  ...props
}: SelectPrimitive.Value.Props): React.ReactElement {
  return (
    <SelectPrimitive.Value
      className={cn("min-w-0 truncate data-placeholder:text-secondary", className)}
      data-slot="select-value"
      {...props}
    />
  );
}

// 覆盖 Base UI 默认的 alignItemWithTrigger=true，避免弹出层按选中项偏移。
export function SelectPopup({
  className,
  children,
  width = "anchor",
  side = "bottom",
  sideOffset = 4,
  align = "start",
  alignOffset = 0,
  alignItemWithTrigger = false,
  anchor,
  portalProps,
  ...props
}: SelectPrimitive.Popup.Props & {
  // anchor 与触发器同宽；flexible 按内容伸缩，用于窄触发器上的长选项列表。
  width?: "anchor" | "flexible";
  portalProps?: SelectPrimitive.Portal.Props;
  side?: SelectPrimitive.Positioner.Props["side"];
  sideOffset?: SelectPrimitive.Positioner.Props["sideOffset"];
  align?: SelectPrimitive.Positioner.Props["align"];
  alignOffset?: SelectPrimitive.Positioner.Props["alignOffset"];
  alignItemWithTrigger?: SelectPrimitive.Positioner.Props["alignItemWithTrigger"];
  anchor?: SelectPrimitive.Positioner.Props["anchor"];
}): React.ReactElement {
  return (
    <SelectPrimitive.Portal {...portalProps}>
      <SelectPrimitive.Positioner
        align={align}
        alignItemWithTrigger={alignItemWithTrigger}
        alignOffset={alignOffset}
        anchor={anchor}
        className="z-50 select-none"
        data-slot="select-positioner"
        side={side}
        sideOffset={sideOffset}
      >
        <SelectPrimitive.Popup
          className={cn(
            width === "anchor" ? "min-w-(--anchor-width)" : POPUP_WIDTH.flexible,
            POPUP_SURFACE,
            POPUP_MOTION,
          )}
          data-slot="select-popup"
          {...props}
        >
          <SelectPrimitive.List
            className={cn(
              "flex max-h-[min(32rem,var(--available-height))] min-h-0 flex-col overflow-y-auto overflow-x-clip outline-none",
              POPUP_LIST_PADDING,
              className,
            )}
            data-slot="select-list"
          >
            {children}
          </SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: SelectPrimitive.Item.Props): React.ReactElement {
  return (
    <SelectPrimitive.Item
      className={cn(POPUP_ROW, "shrink-0", className)}
      data-slot="select-item"
      {...props}
    >
      <SelectPrimitive.ItemText className="min-w-0 max-w-full flex-1 truncate">
        {children}
      </SelectPrimitive.ItemText>
      <span className="inline-flex size-5 shrink-0 items-center justify-center self-center md:size-4">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  );
}
