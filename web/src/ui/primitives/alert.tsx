import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { STATUS_ICONS } from "#/ui/primitives/status";

const alertVariants = cva(
  "relative grid w-full grid-cols-[calc(var(--spacing)*4)_1fr] items-start gap-x-2 gap-y-0.5 rounded-lg border px-3 py-2.5 text-primary text-xs has-data-[slot=alert-action]:sm:grid-cols-[calc(var(--spacing)*4)_1fr_auto] has-data-[slot=alert-action]:not-has-data-[slot=alert-title]:items-center has-data-[slot=alert-action]:not-has-data-[slot=alert-description]:items-center has-data-[slot=alert-title]:has-data-[slot=alert-description]:*:data-[slot=alert-action]:sm:row-end-3 [&>svg]:h-lh [&>svg]:w-4",
  {
    variants: {
      variant: {
        error: "border-negative/15 bg-negative-surface [&>svg]:text-negative",
        warning: "border-yellow-base/20 bg-yellow-base/8 [&>svg]:text-yellow-strong",
      },
    },
  },
);

export function Alert({
  children,
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & {
  variant: NonNullable<VariantProps<typeof alertVariants>["variant"]>;
}): React.ReactElement {
  const Icon = STATUS_ICONS[variant];
  return (
    <div
      className={cn(alertVariants({ variant }), className)}
      data-slot="alert"
      role="alert"
      {...props}
    >
      <Icon />
      {children}
    </div>
  );
}

export function AlertTitle({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div className={cn("col-start-2 font-book", className)} data-slot="alert-title" {...props} />
  );
}

export function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("col-start-2 flex flex-col gap-2.5 text-secondary leading-5", className)}
      data-slot="alert-description"
      {...props}
    />
  );
}
