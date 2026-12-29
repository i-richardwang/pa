import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { useLabels } from "./magpie/components/ui/contract/labels";
import { BUTTON_ICON, GLYPH_BUTTON } from "./magpie/components/ui/cromma/button";
import { Spinner } from "./magpie/components/ui/index";

export const FOCUS_RING = "cromma-focus-ring";

// PA 的分页、弹层触发器与关闭键通过 render 组合；它们沿用 Cromma 的键面和反馈。
const buttonVariants = cva(
  "cromma-button [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: { size: "default", variant: "secondary" },
    variants: {
      size: {
        default: "cromma-button-md pointer-coarse:min-h-10",
        lg: "cromma-button-lg",
        xs: "cromma-button-sm pointer-coarse:min-h-8",
        icon: "cromma-button-pill pointer-coarse:size-10",
        "icon-sm": "cromma-button-md pointer-coarse:size-8",
        "icon-xs": "cromma-button-sm pointer-coarse:size-7",
      },
      variant: {
        primary: "cromma-button-primary",
        secondary: "cromma-button-secondary",
        tertiary: "cromma-button-ghost",
        "tertiary-subtle":
          "cromma-button-ghost not-data-disabled:text-ink-2 not-data-disabled:hover:text-ink",
        "tertiary-more-subtle":
          "cromma-button-ghost not-data-disabled:text-ink-3 not-data-disabled:hover:text-ink",
        "primary-destructive": "cromma-button-danger",
        "secondary-destructive": "cromma-button-ghost not-data-disabled:text-ink-danger",
      },
      circular: { true: "rounded-full! [corner-shape:round]" },
    },
  },
);
export type ButtonProps = useRender.ComponentProps<"button"> & {
  size?: VariantProps<typeof buttonVariants>["size"];
  icon?: React.ReactNode;
  iconPosition?: "start" | "end";
  circular?: boolean;
  loading?: boolean;
  variant?: VariantProps<typeof buttonVariants>["variant"];
  /** 暂不可操作时保留键盘焦点和提示。需要退出 Tab 顺序时用 disabled。 */
  unavailable?: boolean;
};

// Composed triggers keep their own event and ref contracts, with Cromma's bare icon keys.
const glyphSizes = {
  icon: "cromma-icon-button-md pointer-coarse:size-10",
  "icon-sm": "cromma-icon-button-md pointer-coarse:size-8",
  "icon-xs": "cromma-icon-button-sm pointer-coarse:size-7",
};

export function Button({
  className,
  variant,
  size,
  icon,
  iconPosition = "start",
  circular,
  render,
  children,
  loading = false,
  unavailable = false,
  disabled: disabledProp,
  onClick,
  ...props
}: ButtonProps): React.ReactElement {
  const labels = useLabels();
  const isDisabled = Boolean(loading || unavailable || disabledProp);
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] = render
    ? undefined
    : "button";

  const iconOnly = size === "icon" || size === "icon-sm" || size === "icon-xs";
  const glyph = iconOnly && variant?.startsWith("tertiary") ? glyphSizes[size] : null;
  const contentClass = iconOnly
    ? "cromma-button-icon-only"
    : !icon
      ? "cromma-button-words"
      : iconPosition === "start"
        ? "cromma-button-icon-start"
        : "cromma-button-icon-end";
  const content = glyph ? (
    <span className={BUTTON_ICON}>{icon ?? children}</span>
  ) : icon ? (
    <>
      <span className={BUTTON_ICON}>{icon}</span>
      {!iconOnly && <span className="cromma-button-label">{children}</span>}
    </>
  ) : (
    children
  );
  const defaultProps = {
    children: (
      <>
        {loading ? (
          <span className="opacity-0 inline-flex items-center gap-[inherit]">{content}</span>
        ) : (
          content
        )}
        {loading && (
          <span aria-hidden="true" data-slot="loading-mark" className="cromma-button-busy">
            <Spinner size={size === "default" || size === "icon" || !size ? "md" : "sm"} />
          </span>
        )}
      </>
    ),
    className: cn(
      glyph ? [GLYPH_BUTTON, glyph] : [buttonVariants({ circular, size, variant }), contentClass],
      className,
    ),
    "data-disabled": isDisabled || undefined,
    "aria-busy": loading || undefined,
    "aria-description": loading ? labels.inProgress : undefined,
    "aria-disabled": loading || unavailable || (render && disabledProp) || undefined,
    "data-loading": loading ? "" : undefined,
    "data-slot": "button",
    disabled: disabledProp,
    onClick: isDisabled
      ? (event: React.MouseEvent<HTMLButtonElement>) => {
          event.preventDefault();
          event.stopPropagation();
        }
      : onClick,
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
