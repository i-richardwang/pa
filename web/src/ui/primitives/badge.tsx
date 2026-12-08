import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";
import type React from "react";
import { cn } from "#/lib/cn";

const badgeVariants = cva(
  "inline-flex h-6 min-w-0 max-w-[160px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 text-sm shadow-control md:h-5 md:px-[7px] md:text-2xs [&_svg:not([class*='size-'])]:size-3 [&_svg]:pointer-events-none [&_svg]:shrink-0 [button&,a&]:cursor-pointer",
  {
    defaultVariants: {
      variant: "neutral",
    },
    variants: {
      variant: {
        neutral: "border-trans-10 text-secondary [button&,a&]:hover:bg-trans-5",
        error: "border-negative-strong/10 bg-negative-surface text-negative-strong",
        success: "border-positive/15 bg-positive/8 text-positive",
        warning: "border-yellow-base/20 bg-yellow-base/8 text-yellow-strong",
      },
    },
  },
);

export interface BadgeProps extends useRender.ComponentProps<"span"> {
  variant?: VariantProps<typeof badgeVariants>["variant"];
}

export function Badge({ className, variant, render, ...props }: BadgeProps): React.ReactElement {
  const defaultProps = {
    className: cn(badgeVariants({ className, variant })),
    "data-slot": "badge",
  };

  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(defaultProps, props),
    render,
  });
}
