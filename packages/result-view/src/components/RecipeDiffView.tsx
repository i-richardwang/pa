import {
  aggregateText,
  type CanonicalHybridStep,
  type Definition,
  type DefinitionChange,
  type DefinitionDiff,
  type Equivalence,
  formatRowStep,
  type MetadataChange,
  type MetricChange,
  type StepChange,
  type TermContext,
  termText,
} from "@pa/kernel/protocol";
import { TriangleAlert } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import {
  diffLines,
  keptNames,
  paramLines,
  type RecipeLine,
  stepLines,
} from "../compiler/recipe_lines.ts";
import { DisclosureButton } from "./Disclosure.tsx";
import { type OpenMetric, RecipeLines, Sign, StepTitle } from "./RecipeView.tsx";

/** How far a definition is from the one it is held against, in a few words. */
export const DEPARTURE: Record<Equivalence, string> = {
  identical: "两边的定义完全相同",
  wording: "仅名称、说明或引用版本有调整",
  interface: "参数或主度量有调整",
  calculation: "计算有变化",
};

const PART: Record<DefinitionChange["part"], string> = {
  formula: "计算公式",
  aggregate: "统计方式",
  condition: "筛选条件",
  rows: "处理规则",
  result: "结果处理",
  field: "计算字段",
  grouping: "分组方式",
};
const partOf = (change: DefinitionChange): string =>
  change.part === "rows" && (change.after ?? change.before)?.r === "read"
    ? "数据来源"
    : PART[change.part];

/** One side of a change in words, or nothing where that side has no such part. */
function sideText(
  change: DefinitionChange,
  side: "before" | "after",
  ctx: TermContext,
): string | undefined {
  switch (change.part) {
    case "formula":
    case "condition": {
      const term = change[side];
      return term && termText(term, ctx);
    }
    case "aggregate":
      return aggregateText(change[side], ctx);
    case "rows":
    case "result": {
      const step = change[side];
      return step && formatRowStep(step, ctx, change.part === "result" ? "分组" : "记录");
    }
    case "field": {
      const field = change[side];
      return field && `${field.title} = ${termText(field.term, ctx)}`;
    }
    case "grouping": {
      const titles = change[side].map(({ title }) => title);
      return titles.length ? `按${titles.join("、")}分组` : "不分组";
    }
  }
}

function ChangeSides({
  change,
  labels,
}: { change: DefinitionChange } & Pick<DefinitionDiff, "labels">) {
  const before = sideText(change, "before", { labels: labels.base });
  const after = sideText(change, "after", { labels: labels.head });
  if (before === after)
    return (
      <p>
        {after}
        <span className="ml-2 text-secondary">文字相同，所依据的内容已变，详见配方改动</span>
      </p>
    );
  return (
    <>
      {before !== undefined && (
        <p className="flex gap-x-1.5 text-secondary">
          <Sign sign="−" />
          <del className="min-w-0 no-underline">{before}</del>
        </p>
      )}
      {after !== undefined && (
        <p className="flex gap-x-1.5 text-primary">
          <Sign sign="+" />
          <ins className="min-w-0 no-underline">{after}</ins>
        </p>
      )}
    </>
  );
}

/** What changed in what is computed, gathered under the figures or measures it reaches. */
function DefinitionChanges({ changes, labels }: Pick<DefinitionDiff, "changes" | "labels">) {
  const subject = ({ affects }: DefinitionChange) => {
    const figures = affects.flatMap(({ figure }) => figure ?? []);
    const keys = figures.length ? figures : affects.map(({ measure }) => measure);
    return [...new Set(keys.map((key) => labels.head[key] ?? labels.base[key] ?? key))].join("、");
  };
  return (
    <section aria-label="口径变化" className="space-y-2">
      {[...Map.groupBy(changes, subject)].map(([name, held]) => (
        <div key={name} className="space-y-1">
          <p className="font-book text-primary">{name}</p>
          <dl className="grid grid-cols-[4.25rem_minmax(0,1fr)] gap-x-4 gap-y-1.5">
            {[...Map.groupBy(held, partOf)].map(([part, alike]) => (
              <div key={part} className="col-span-2 grid grid-cols-subgrid">
                <dt className="text-secondary">{part}</dt>
                <dd className="min-w-0 space-y-0.5 break-words">
                  {alike.map((change) => (
                    <ChangeSides key={JSON.stringify(change)} change={change} labels={labels} />
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </section>
  );
}

/** What stands in a step's heading, compared like the rest of it. */
const headingLines = ({ id, op, label }: CanonicalHybridStep): RecipeLine[] =>
  Object.entries({ id, op, label }).flatMap(([name, value]) =>
    value === undefined ? [] : [{ depth: 0, name, value }],
  );

function EditedStep({ site, before, after }: StepChange) {
  const lines =
    before && after
      ? diffLines(
          [...headingLines(before), ...stepLines(before)],
          [...headingLines(after), ...stepLines(after)],
        )
      : diffLines(before ? stepLines(before) : [], after ? stepLines(after) : []);
  return (
    <li data-edited-step={site.step} className="space-y-0.5">
      <StepTitle step={after ?? before} id={site.step}>
        {!before && <span className="text-positive">新增</span>}
        {!after && <span className="text-negative">删除</span>}
      </StepTitle>
      {site.via && (
        <p className="text-secondary">
          在引用的指标内，经 <span className="break-all font-mono">{site.via.join(" → ")}</span>
        </p>
      )}
      <RecipeLines lines={lines} />
    </li>
  );
}

const METADATA: Record<MetadataChange["field"], string> = {
  title: "名称",
  description: "说明",
  domain: "业务域",
};
const named = (name: string, value: string | undefined): RecipeLine[] =>
  value === undefined ? [] : [{ depth: 0, name, value }];

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section
    aria-label={title}
    className="space-y-0.5 border-trans-10 border-t pt-3 first:border-t-0 first:pt-0"
  >
    <p className="font-medium text-primary">{title}</p>
    {children}
  </section>
);

/** Titles of every metric a definition calls, by id. */
const calledTitles = (reading: Definition | undefined): Map<string, string> =>
  new Map(
    Object.values(reading?.uses ?? {}).flatMap((use) => [
      ...calledTitles(use.reading),
      [use.unit_id, use.title] as const,
    ]),
  );

/**
 * How one definition departs from another: first what a reader would notice about its caliber, then,
 * once asked for, every edited step in canonical Hybrid.
 */
export function RecipeDiffView({
  diff,
  reading,
  defaultExpanded = false,
  onOpenMetric,
}: {
  diff: DefinitionDiff;
  /** The edited definition, which names the metrics it calls. */
  reading?: Definition;
  defaultExpanded?: boolean;
  onOpenMetric?: OpenMetric;
}) {
  const { equivalence, changes, labels, steps, params, primary_measure, pins, metadata } = diff;
  const unlocated = equivalence === "calculation" && !changes.length;
  const [open, setOpen] = useState(defaultExpanded || unlocated);
  const id = useId();
  if (equivalence === "identical")
    return <p className="text-secondary text-xs">{DEPARTURE.identical}。</p>;
  const kept = new Set([...keptNames(diff)].map((key) => labels.head[key] ?? key));
  const titles = calledTitles(reading);
  const count = steps.length + params.length + (primary_measure ? 1 : 0);
  return (
    <div data-recipe-diff className="space-y-3 text-xs leading-5">
      {equivalence !== "calculation" && <p>{DEPARTURE[equivalence]}，计算逻辑不变。</p>}
      {kept.size > 0 && (
        <p data-name-kept className="flex items-baseline gap-1.5 text-yellow-strong">
          <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0 self-center" />
          定义已变，名称{[...kept].map((title) => `「${title}」`).join("")}沿用
        </p>
      )}
      {unlocated && <p>计算有变化，未能定位到口径部件，请查看下方配方改动</p>}
      {changes.length > 0 && <DefinitionChanges changes={changes} labels={labels} />}
      {pins.length > 0 && (
        <ul aria-label="引用版本变化" className="space-y-0.5">
          {pins.map(({ step_id, unit_id, before, after }) => {
            const title = titles.get(unit_id) ?? unit_id;
            return (
              <li key={step_id} className="flex flex-wrap items-baseline gap-x-2">
                {onOpenMetric ? (
                  <button
                    type="button"
                    className="cursor-pointer rounded-xs text-left text-interactive-strong underline-offset-4 hover:underline pa-focus"
                    onClick={() => onOpenMetric({ id: unit_id, version: after, title })}
                  >
                    {title}
                  </button>
                ) : (
                  <span className="text-primary">{title}</span>
                )}
                <span className="text-secondary tabular-nums">
                  v{before} → v{after}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {(count > 0 || metadata) && (
        <DisclosureButton open={open} panelId={id} onToggle={() => setOpen(!open)}>
          配方改动{count > 0 && `（${count} 处）`}
        </DisclosureButton>
      )}
      {open && (count > 0 || metadata) && (
        <div id={id} className="space-y-3 rounded-lg bg-surface-secondary p-3 text-2xs leading-5">
          {steps.length > 0 && (
            <ol className="space-y-2.5">
              {steps.map((change) => (
                <EditedStep
                  key={[...(change.site.via ?? []), change.site.step].join("/")}
                  {...change}
                />
              ))}
            </ol>
          )}
          {count > 0 && diff.unchanged_steps > 0 && (
            <p className="text-secondary">⋯ {diff.unchanged_steps} 步未变</p>
          )}
          {params.length > 0 && (
            <Section title="参数">
              {params.map(({ name, before, after }) => (
                <div key={name}>
                  <RecipeLines
                    lines={diffLines(
                      before ? paramLines(before) : [],
                      after ? paramLines(after) : [],
                    )}
                  />
                </div>
              ))}
            </Section>
          )}
          {primary_measure && (
            <Section title="主度量">
              <RecipeLines
                lines={diffLines(
                  named("primary_measure", primary_measure.before),
                  named("primary_measure", primary_measure.after),
                )}
              />
            </Section>
          )}
          {metadata && (
            <Section title="名称与说明">
              {metadata.map(({ field, before, after }) => (
                <div key={field}>
                  <RecipeLines
                    lines={diffLines(named(METADATA[field], before), named(METADATA[field], after))}
                  />
                </div>
              ))}
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

/** The changes of every derived metric of a view, each under its name once there are several. */
export function MetricChanges({
  changes,
  reading,
  defaultExpanded,
  onOpenMetric,
}: {
  changes: readonly MetricChange[];
  /** The definition on show, which names the metrics called. */
  reading?: Definition;
  defaultExpanded?: boolean;
  onOpenMetric?: OpenMetric;
}) {
  return (
    <div className="space-y-4">
      {changes.map(({ use_id, title, diff }) => (
        <section key={use_id} aria-label={title} className="space-y-1.5 text-xs">
          {changes.length > 1 && <h4 className="font-medium text-primary">{title}</h4>}
          <RecipeDiffView
            diff={diff}
            reading={reading}
            defaultExpanded={defaultExpanded}
            onOpenMetric={onOpenMetric}
          />
        </section>
      ))}
    </div>
  );
}
