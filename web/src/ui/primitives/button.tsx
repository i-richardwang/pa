import { LoadingMark } from "@pa/result-view";
import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "#/lib/cn";

export const buttonVariants = cva(
  "pa-focus relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap border font-book text-xs pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 disabled:pointer-events-none not-data-loading:disabled:text-trans-20 data-loading:select-none data-loading:text-transparent [&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:-mx-0.5 [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        default: "h-8 rounded-full px-[calc(--spacing(3)-1px)]",
        lg: "h-10 rounded-full px-[calc(--spacing(3.5)-1px)]",
        compact: "h-6 gap-1 rounded-full px-[calc(--spacing(2.5)-1px)] text-2xs",
        icon: "size-8 rounded-full",
        "icon-sm": "size-7 rounded-md",
        "icon-xs": "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        default:
          "border-trans-10 bg-transparent text-primary hover:border-trans-15 data-pressed:bg-trans-2 *:data-[slot=loading-mark]:text-primary",
        filled:
          "border-transparent bg-surface-inverse text-inverse transition-opacity duration-300 ease-out hover:opacity-85 data-pressed:opacity-70 not-data-loading:disabled:bg-trans-5 not-data-loading:disabled:text-primary/25 *:data-[slot=loading-mark]:text-inverse",
        subtle:
          "border-transparent text-primary hover:bg-trans-5 data-pressed:bg-trans-5 *:data-[slot=loading-mark]:text-primary",
        danger:
          "border-transparent bg-negative text-inverse transition-opacity duration-300 ease-out hover:opacity-85 data-pressed:opacity-70 not-data-loading:disabled:bg-trans-5 not-data-loading:disabled:text-primary/25 *:data-[slot=loading-mark]:text-inverse",
        "danger-subtle":
          "border-transparent text-negative hover:bg-negative/8 data-pressed:bg-negative/8 *:data-[slot=loading-mark]:text-negative",
      },
    },
  },
);

export interface ButtonProps extends useRender.ComponentProps<"button"> {
  variant?: VariantProps<typeof buttonVariants>["variant"];
  size?: VariantProps<typeof buttonVariants>["size"];
  loading?: boolean;
}

export function Button({
  className,
  variant,
  size,
  render,
  children,
  loading = false,
  disabled: disabledProp,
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
              size === "lg" ? "scale-75" : "scale-[0.6]",
            )}
            decorative
          />
        )}
      </>
    ),
    className: cn(buttonVariants({ className, size, variant })),
    "aria-disabled": loading || undefined,
    "data-loading": loading ? "" : undefined,
    "data-slot": "button",
    disabled: isDisabled,
    type: typeValue,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}
