import type * as React from "react";
import { cn } from "#/lib/cn";
import { MAIN_CARD_BODY_INSET } from "#/ui/index";

export function ChartStage({
  heading,
  footer,
  children,
}: {
  heading?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col" data-slot="chart-stage">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" data-slot="chart-stage-main">
        <div
          className={cn("flex min-h-0 flex-1 flex-col", MAIN_CARD_BODY_INSET)}
          data-slot="chart-stage-body"
        >
          {heading}
          <div
            className="flex min-h-0 flex-1 flex-col overflow-hidden"
            data-slot="chart-stage-result"
          >
            {children}
          </div>
        </div>
        {footer ? (
          <div className="shrink-0" data-slot="chart-stage-footer">
            {footer}
          </div>
        ) : null}
      </section>
    </div>
  );
}

export function ChartStageHeading({
  title,
  sub,
  extra,
  className,
}: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  extra?: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn("mb-3 flex shrink-0 flex-col gap-3", className)}
      data-slot="chart-stage-heading"
    >
      <div className="min-w-0">
        <h1 className="mb-0.5 truncate font-medium text-primary text-2xl md:mb-1">{title}</h1>
        {sub ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-tertiary text-2xs">
            {sub}
          </div>
        ) : null}
      </div>
      {extra}
    </div>
  );
}
