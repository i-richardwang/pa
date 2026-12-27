import {
  aggregateText,
  formatRowStep,
  resolveLeafLabels,
  termText,
  unitLabel,
} from "@pa/kernel/protocol";
import type { MetricInspection } from "@pa/server/console-protocol";
import { ArrowLeftRightIcon, HashIcon, LayersIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Magpie } from "#/ui/index";

function summary({ metric, reading, recipe }: MetricInspection) {
  const measure =
    reading.measures.find((item) => item.key === recipe.primary_measure) ?? reading.measures[0];
  if (!measure) return { text: metric.description };
  const { formula, quantity } = measure;
  const ctx = { labels: resolveLeafLabels(measure, reading) };
  const figure = formula.t === "figure" ? reading.figures[formula.key] : undefined;
  const steps = figure && reading.rows[figure.rows]?.steps;
  const read = steps?.find((step) => step.r === "read");
  const calculation = figure
    ? [
        read?.scope && termText(read.scope, ctx),
        ...(steps?.filter((step) => step.r === "filter").map((step) => formatRowStep(step, ctx)) ??
          []),
        figure.where && termText(figure.where, ctx),
        aggregateText(figure, ctx),
      ]
        .filter(Boolean)
        .join("，")
    : termText(formula, ctx);
  const text =
    metric.description && metric.description !== metric.title ? metric.description : calculation;
  const time = read?.time_label;
  const unit = unitLabel(measure);
  const meta = [
    time && !text.includes(time) && time,
    unit && `单位 ${unit}`,
    reading.measures.length > 1 && `共 ${reading.measures.length} 项输出`,
  ]
    .filter(Boolean)
    .join(" · ");
  return { text, meta, quantity };
}

export function MetricTicket({
  inspection,
  sources,
}: {
  inspection: MetricInspection;
  sources: ReactNode;
}) {
  const { metric, reading } = inspection;
  const { text, meta, quantity } = summary(inspection);
  const flow = quantity === "flow";
  const Icon = flow ? ArrowLeftRightIcon : quantity === "stock" ? LayersIcon : HashIcon;
  const domain = metric.domain?.trim();
  return (
    <Magpie.Ticket
      title={metric.title}
      icon={<Icon />}
      color={
        flow
          ? "color-mix(in srgb, var(--ruby-70) 36%, var(--yellow-75))"
          : "color-mix(in srgb, var(--blue-75) 55%, var(--gray-strong))"
      }
      figure={domain && domain.length <= 8 ? domain : undefined}
      className="min-w-0 shrink-0"
    >
      {text || meta || (domain && domain.length > 8) ? (
        <Magpie.TicketPiece>
          <div className="space-y-1 px-0.5 py-2">
            {domain && domain.length > 8 ? <p>{domain}</p> : null}
            {text ? (
              <p
                className={`text-pretty text-body font-medium text-primary ${text === metric.description ? "" : "line-clamp-3"}`}
              >
                {text}
              </p>
            ) : null}
            {meta ? <p>{meta}</p> : null}
          </div>
        </Magpie.TicketPiece>
      ) : null}
      {reading.org_context || sources ? (
        <Magpie.TicketPiece>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 px-0.5 py-2 leading-5">
            {reading.org_context ? (
              <>
                <dt>组织归属</dt>
                <dd className="text-primary">{reading.org_context}</dd>
              </>
            ) : null}
            {sources ? (
              <>
                <dt>数据来源</dt>
                <dd className="space-y-2 text-primary">{sources}</dd>
              </>
            ) : null}
          </dl>
        </Magpie.TicketPiece>
      ) : null}
    </Magpie.Ticket>
  );
}
