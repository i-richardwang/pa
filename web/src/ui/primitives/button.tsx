import { LoadingMark } from "@pa/result-view";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "#/lib/cn";

export const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-[1.5px] focus-visible:ring-interactive-base";

export const CONTROL_SURFACE =
  "border border-trans-10 bg-surface-control shadow-control md:hover:border-trans-15 md:hover:bg-surface-control-hover dark:border-trans-5 dark:md:hover:border-trans-10";

const FILLED_DISABLED =
  "not-data-loading:disabled:bg-trans-5 not-data-loading:disabled:text-trans-25";
const PLAIN_DISABLED =
  "disabled:bg-none disabled:shadow-none not-data-loading:disabled:text-trans-20";
const FILLED_FEEDBACK =
  "transition-opacity duration-300 ease-out hover:opacity-85 active:opacity-70";

export const buttonVariants = cva(
  cn(
    "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-book text-xs disabled:pointer-events-none disabled:cursor-default data-loading:select-none data-loading:text-transparent [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
    FOCUS_RING,
  ),
  {
    defaultVariants: {
      circular: false,
      size: "default",
      variant: "secondary",
    },
    variants: {
      size: {
        default: "h-10 px-3.5 md:h-8 md:px-3",
        xs: "h-7 gap-1.5 px-3 md:h-6 md:gap-1 md:px-2.5",
        icon: "size-10 rounded-[10px] md:size-8 md:rounded-lg",
        "icon-sm": "size-8 rounded-lg md:size-7 md:rounded-md",
        "icon-xs": "size-7 rounded-lg md:size-6 md:rounded-md",
      },
      variant: {
        primary: cn(
          "bg-surface-inverse text-inverse *:data-[slot=loading-mark]:text-inverse",
          FILLED_DISABLED,
          FILLED_FEEDBACK,
        ),
        secondary: cn(
          CONTROL_SURFACE,
          "text-primary active:bg-trans-2 *:data-[slot=loading-mark]:text-primary",
          PLAIN_DISABLED,
        ),
        tertiary: cn(
          "bg-transparent text-primary hover:bg-trans-5 active:bg-trans-5 data-popup-open:bg-trans-5 *:data-[slot=loading-mark]:text-primary",
          PLAIN_DISABLED,
        ),
        "tertiary-subtle": cn(
          "text-secondary hover:bg-trans-5 active:bg-trans-5 data-popup-open:bg-trans-5 md:hover:text-primary",
          PLAIN_DISABLED,
        ),
        "tertiary-more-subtle": cn(
          "text-tertiary data-popup-open:bg-trans-5 md:hover:bg-trans-5 md:hover:text-primary md:active:bg-trans-10",
          PLAIN_DISABLED,
        ),
        "primary-destructive": cn(
          "bg-negative text-white dark:bg-negative-weak dark:text-black *:data-[slot=loading-mark]:text-inverse",
          FILLED_DISABLED,
          FILLED_FEEDBACK,
        ),
        "secondary-destructive": cn(
          "bg-negative-surface text-negative-strong active:bg-negative-weaker md:hover:bg-negative-weaker *:data-[slot=loading-mark]:text-negative",
          FILLED_DISABLED,
        ),
      },
      circular: {
        false: "",
        true: "rounded-full!",
      },
      unavailable: {
        false: "",
        true: "cursor-default",
      },
    },
    // 不可用按钮外观同禁用态，悬停与按下不再变化。
    compoundVariants: [
      {
        unavailable: true,
        variant: ["tertiary", "tertiary-subtle", "tertiary-more-subtle"],
        class:
          "text-trans-20 hover:bg-transparent active:bg-transparent data-popup-open:bg-transparent md:hover:bg-transparent md:hover:text-trans-20 md:active:bg-transparent",
      },
      {
        unavailable: true,
        variant: "secondary",
        class:
          "text-trans-20 shadow-none active:bg-surface-control md:hover:border-trans-10 md:hover:bg-surface-control dark:md:hover:border-trans-5",
      },
      {
        unavailable: true,
        variant: ["primary", "primary-destructive", "secondary-destructive"],
        class:
          "bg-trans-5 text-trans-25 hover:opacity-100 active:bg-trans-5 active:opacity-100 md:hover:bg-trans-5 dark:bg-trans-5 dark:text-trans-25",
      },
    ],
  },
);

export interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: VariantProps<typeof buttonVariants>["variant"];
  size?: VariantProps<typeof buttonVariants>["size"];
  circular?: boolean;
  loading?: boolean;
  /** 不可用但仍可聚焦与悬停，用于由提示说明原因的按钮；点击不触发。 */
  unavailable?: boolean;
}

export function Button({
  className,
  variant,
  size,
  circular,
  render,
  children,
  loading = false,
  unavailable = false,
  disabled: disabledProp,
  onClick,
  ...props
}: ButtonProps): React.ReactElement {
  const isDisabled: boolean = Boolean(loading || disabledProp);
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] = render
    ? undefined
    : "button";

  const defaultProps = {
    children: (
      <>
        {children}
        {loading && (
          <LoadingMark
            className={cn(
              "pointer-events-none absolute",
              size === "default" || size === "icon" || size === undefined
                ? "scale-75"
                : "scale-[0.6]",
            )}
            decorative
          />
        )}
      </>
    ),
    className: cn(buttonVariants({ circular, className, size, unavailable, variant })),
    "aria-disabled": loading || unavailable || undefined,
    "data-loading": loading ? "" : undefined,
    "data-slot": "button",
    disabled: isDisabled,
    onClick: unavailable ? undefined : onClick,
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
