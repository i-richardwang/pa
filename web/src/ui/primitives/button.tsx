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
export const buttonVariants = cva(
  "cromma-button [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: { size: "default", variant: "secondary" },
    variants: {
      size: {
        default: "cromma-button-md cromma-button-words pointer-coarse:min-h-10",
        xs: "cromma-button-sm cromma-button-words pointer-coarse:min-h-8",
        icon: "cromma-button-pill cromma-button-icon-only pointer-coarse:size-10",
        "icon-sm": "cromma-button-md cromma-button-icon-only pointer-coarse:size-8",
        "icon-xs": "cromma-button-sm cromma-button-icon-only pointer-coarse:size-7",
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
  circular?: boolean;
  loading?: boolean;
} & (
    | { variant?: VariantProps<typeof buttonVariants>["variant"]; unavailable?: false }
    | {
        variant: "tertiary" | "tertiary-subtle";
        /** 保持可聚焦、可悬停以显示原因提示，点击不触发。 */
        unavailable?: boolean;
      }
  );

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
  const isDisabled: boolean = Boolean(loading || disabledProp);
  const typeValue: React.ButtonHTMLAttributes<HTMLButtonElement>["type"] = render
    ? undefined
    : "button";

  const glyph =
    (size === "icon" || size === "icon-sm" || size === "icon-xs") && variant?.startsWith("tertiary")
      ? glyphSizes[size]
      : null;
  const content = glyph ? <span className={BUTTON_ICON}>{children}</span> : children;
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
      glyph ? [GLYPH_BUTTON, glyph] : buttonVariants({ circular, size, variant }),
      className,
    ),
    "data-disabled": isDisabled || unavailable || undefined,
    "aria-busy": loading || undefined,
    "aria-description": loading ? labels.inProgress : undefined,
    "aria-disabled": loading || unavailable || undefined,
    "data-loading": loading ? "" : undefined,
    "data-slot": "button",
    disabled: disabledProp,
    onClick:
      loading || unavailable
        ? (event: React.MouseEvent<HTMLButtonElement>) => event.preventDefault()
        : onClick,
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
