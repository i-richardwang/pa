import type * as React from "react";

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
        <div className="flex min-h-0 flex-1 flex-col pb-4" data-slot="chart-stage-body">
          {heading}
          {/* 结果区与标题块同为左右 24px 的一栏。 */}
          <div
            className="mx-6 flex min-h-0 flex-1 flex-col overflow-hidden"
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

// 结果标题区：标题可就地改名，副标题为解析后的主期间。
export function ChartStageHeading({
  title,
  subtitle,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="mx-6 mb-4 flex shrink-0 flex-col gap-4" data-slot="chart-stage-heading">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <h1
            className="select-text truncate font-medium text-2xl text-primary md:mb-0.5"
            data-slot="chart-stage-title"
          >
            {title}
          </h1>
          {subtitle ? (
            <p
              className="mb-1 w-full select-text truncate text-lg text-tertiary"
              data-slot="chart-stage-subtitle"
            >
              {subtitle}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}
