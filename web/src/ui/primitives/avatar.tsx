import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "#/lib/cn";

const avatarVariants = cva("flex shrink-0 items-center justify-center overflow-hidden font-book", {
  defaultVariants: { shape: "round", size: "default", tone: "muted" },
  variants: {
    shape: {
      round: "rounded-full",
      square: "rounded-[18%]",
    },
    size: {
      xs: "size-6 text-3xs [&_svg]:size-3.5",
      sm: "size-7 text-3xs [&_svg]:size-4",
      default: "size-8 text-3xs [&_svg]:size-4",
      lg: "size-13 text-xs [&_svg]:size-6",
    },
    tone: {
      muted: "bg-trans-5 text-secondary",
      accent: "bg-blue-weaker text-primary",
      ink: "bg-surface-inverse text-inverse",
    },
  },
});

export function Avatar({
  className,
  shape,
  size,
  tone,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof avatarVariants>): React.ReactElement {
  return (
    <span
      className={cn(avatarVariants({ shape, size, tone }), className)}
      data-slot="avatar"
      {...props}
    />
  );
}
