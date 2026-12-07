import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn } from "#/lib/cn";
import { STATUS_ICONS } from "#/ui/primitives/status";

const alertVariants = cva(
  "relative grid w-full grid-cols-[calc(var(--spacing)*4)_1fr] items-start gap-x-2 gap-y-0.5 rounded-lg border px-3.5 py-3 text-pa-fg text-sm has-data-[slot=alert-action]:sm:grid-cols-[calc(var(--spacing)*4)_1fr_auto] has-data-[slot=alert-action]:not-has-data-[slot=alert-title]:items-center has-data-[slot=alert-action]:not-has-data-[slot=alert-description]:items-center has-data-[slot=alert-title]:has-data-[slot=alert-description]:*:data-[slot=alert-action]:sm:row-end-3 [&>svg]:h-lh [&>svg]:w-4",
  {
    variants: {
      variant: {
        error: "border-pa-danger/32 bg-pa-danger/4 [&>svg]:text-pa-danger-fg",
        warning: "border-pa-warning/32 bg-pa-warning/4 [&>svg]:text-pa-warning-fg",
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
    <div className={cn("col-start-2 font-medium", className)} data-slot="alert-title" {...props} />
  );
}

export function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn("col-start-2 flex flex-col gap-2.5 text-pa-muted", className)}
      data-slot="alert-description"
      {...props}
    />
  );
}

export function AlertAction({
  className,
  ...props
}: React.ComponentProps<"div">): React.ReactElement {
  return (
    <div
      className={cn(
        "col-start-2 mt-2 flex shrink-0 flex-wrap items-center gap-2 sm:col-start-3 sm:row-start-1 sm:ms-2 sm:mt-0 sm:self-center",
        className,
      )}
      data-slot="alert-action"
      {...props}
    />
  );
}
