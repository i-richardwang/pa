import { periodText } from "@pa/result-view";
import { type CaliberCard, type CaliberMetricItem, cardContext } from "@pa/kernel/protocol";
import type { WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDownIcon, GitForkIcon, PlayIcon, SparklesIcon } from "lucide-react";
import { Fragment, type ReactElement, type ReactNode, useMemo, useState } from "react";
import {
  inspectMetricQueryOptions,
  officialViewsQueryOptions,
  workspaceQueryOptions,
} from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { ChangeList } from "#/shared/ChangeList";
import { resolveSourceTitle } from "#/shared/catalog";
import { Badge, Button, MenuItem, MetaList, SheetSection } from "#/ui/index";
import { CopyIdItem, InlineLink, PageBody, type PageProps } from "./asset_page";
import { formulaParts } from "./formula";
import { LineageGraph } from "./LineageGraph";
import { metricLineage } from "./lineage_model";
import { QueryState } from "./QueryState";
import { type AssetPage, formatParamDefault, stepLabel } from "./units_model";

type Open = (page: AssetPage) => void;

function Formula({ item, open }: { item: CaliberMetricItem; open: Open }): ReactElement {
  return (
    <p className="text-pretty font-book text-base text-primary leading-7">
      {formulaParts(item.formula, item.refs).map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 同一公式的各段次序固定，内容可以重复
        <Fragment key={index}>
          {part.kind === "metric" ? (
            <InlineLink onClick={() => open({ kind: "metric", id: part.id, title: part.text })}>
              {part.text}
            </InlineLink>
          ) : part.kind === "operator" ? (
            <span className="mx-1.5 text-secondary">{part.text}</span>
          ) : (
            part.text
          )}
        </Fragment>
      ))}
    </p>
  );
}

/** How the metric is computed: its formula, what the metrics in it mean, and whom it counts. */
function Calculation({
  title,
  caliber,
  steps,
  open,
}: {
  title: string;
  caliber: CaliberCard;
  steps: readonly { id: string; op: string; label?: string }[];
  open: Open;
}): ReactElement {
  const [stepsOpen, setStepsOpen] = useState(false);
  const refs = new Map(caliber.metrics.flatMap((m) => m.refs.map((ref) => [ref.title, ref])));
  const details: { label: string; value: ReactNode }[] = [
    ...[...refs.values()].map((ref) => ({ label: ref.title, value: ref.summary })),
    { label: "统计范围", value: caliber.scope.join("、") },
    { label: "筛选条件", value: caliber.filters.join("、") },
    ...(caliber.exploration_stages ?? []).map(({ stage, detail }) => ({
      label: stage,
      value: detail,
    })),
  ];
  return (
    <SheetSection title="计算方式">
      {caliber.metrics.map((item) => (
        <div className="flex flex-col gap-1" key={item.key}>
          {caliber.metrics.length > 1 || item.title !== title ? (
            <span className="text-secondary text-xs">{item.title}</span>
          ) : null}
          <Formula item={item} open={open} />
          {item.org_context ? (
            <span className="text-secondary text-xs">组织归属按{item.org_context}</span>
          ) : null}
        </div>
      ))}
      {details.some(({ value }) => value) ? <MetaList items={details} /> : null}
      {steps.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Button
            aria-expanded={stepsOpen}
            className="-ml-3 self-start md:-ml-2.5"
            onClick={() => setStepsOpen(!stepsOpen)}
            size="xs"
            variant="tertiary-subtle"
          >
            技术步骤
            <ChevronDownIcon
              aria-hidden="true"
              className={`size-3 transition-transform ${stepsOpen ? "rotate-180" : ""}`}
            />
          </Button>
          {stepsOpen ? (
            <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-secondary text-xs">
              {steps.map((step) => (
                <li key={step.id} title={step.id}>
                  {stepLabel(step)}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}
    </SheetSection>
  );
}

/** Where the numbers come from, how recent they are, and which moment and team they belong to. */
function DataRules({
  caliber,
  sourceIds,
  sources,
  open,
}: {
  caliber: CaliberCard;
  sourceIds: readonly string[];
  sources: readonly WorkspaceSource[];
  open: Open;
}): ReactElement {
  const dates = new Set(caliber.watermarks.map((mark) => periodText(mark.through)));
  return (
    <SheetSection title="数据">
      <MetaList
        items={[
          {
            label: "来源",
            value: sourceIds.length ? (
              <span>
                {sourceIds.map((id, at) => {
                  const title = resolveSourceTitle(id, sources);
                  return (
                    <Fragment key={id}>
                      {at > 0 ? "、" : null}
                      <InlineLink onClick={() => open({ kind: "source", id, title })}>
                        {title}
                      </InlineLink>
                    </Fragment>
                  );
                })}
              </span>
            ) : null,
          },
          {
            label: "截至",
            value:
              dates.size <= 1
                ? [...dates][0]
                : caliber.watermarks
                    .map((mark) => `${mark.source} ${periodText(mark.through)}`)
                    .join("；"),
          },
          {
            label: "取数时间",
            value: [...new Set(caliber.metrics.flatMap((m) => m.time_window ?? []))].join("；"),
          },
          // The clock before it is only the one this page was previewed at.
          { label: "组织归属", value: /组织归属(按.+)$/.exec(caliber.time_and_org)?.[1] },
          { label: "注意", value: caliber.notices.join("；") },
        ]}
      />
    </SheetSection>
  );
}

/** One metric in full, from what it means to what is built on it. */
export function MetricPage({ id, from, open, navigation, ask }: PageProps): ReactElement {
  const views = useQuery({ ...officialViewsQueryOptions, enabled: from?.kind === "view" });
  const viewRef =
    from?.kind === "view"
      ? views.data?.find((view) => view.id === from.id)?.metrics.find((ref) => ref.unit_id === id)
      : undefined;
  const query = useQuery(inspectMetricQueryOptions(id, viewRef?.version));
  const workspace = useQuery(workspaceQueryOptions);
  const d = query.data;
  const sources = workspace.data?.sources ?? NO_SOURCES;
  const lineage = useMemo(() => d && metricLineage(d, sources), [d, sources]);
  const metric = d?.metric;
  useRegisterPageContext(
    metric === undefined ? undefined : { label: `指标「${metric.title}」`, unit_id: id },
  );
  if (!d || !metric || !lineage)
    return (
      <PageBody>
        <QueryState query={query} />
      </PageBody>
    );

  const grouping = metric.params.find((param) => param.type === "dimensions");
  const defaults = new Set([viewRef?.params?.[grouping?.name ?? ""] ?? grouping?.default].flat());
  const dimensions = grouping
    ? cardContext(
        { columns: [], effective_watermarks: Object.fromEntries(d.sources.map((s) => [s, ""])) },
        sources,
      ).dimensions.filter((dimension) => dimension.groupable && !defaults.has(dimension.key))
    : [];
  const dependents = d.downstream.length + d.official_views.length + d.boards.length;

  return (
    <PageBody
      actions={
        <>
          {ask ? (
            <Button onClick={ask} variant="tertiary">
              <SparklesIcon aria-hidden="true" />向 AI 提问
            </Button>
          ) : null}
          <Button onClick={() => navigation.runUnit(id)} variant="primary">
            <PlayIcon aria-hidden="true" />
            查看数据
          </Button>
        </>
      }
      menu={
        <>
          {ask ? (
            <MenuItem onClick={() => navigation.forkUnit(id)}>
              <GitForkIcon aria-hidden="true" />
              派生新指标
            </MenuItem>
          ) : null}
          <CopyIdItem id={id} />
        </>
      }
    >
      {metric.description || metric.domain ? (
        <SheetSection>
          {metric.description ? (
            <p className="text-pretty text-primary text-sm leading-6">{metric.description}</p>
          ) : null}
          {metric.domain ? <Badge className="self-start">{metric.domain}</Badge> : null}
        </SheetSection>
      ) : null}
      {d.changes.length > 0 ? (
        <SheetSection title="和原指标的不同">
          <ChangeList changes={d.changes} />
        </SheetSection>
      ) : null}
      <Calculation caliber={d.caliber} open={open} steps={metric.node_ids} title={metric.title} />
      <DataRules caliber={d.caliber} open={open} sourceIds={d.sources} sources={sources} />
      {metric.params.length > 0 ? (
        <SheetSection title="拆分与参数">
          <MetaList
            items={[
              ...metric.params.map((param) => ({
                label: param === grouping ? "默认拆分" : param.title,
                value: formatParamDefault(param, sources, viewRef?.params?.[param.name]),
              })),
              { label: "还可以按", value: dimensions.map((item) => item.title).join("、") },
            ]}
          />
        </SheetSection>
      ) : null}
      {d.assertions.length > 0 ? (
        <SheetSection title="校验用例">
          <ul className="flex flex-col gap-1.5 text-xs leading-5">
            {d.assertions.map((assertion) => (
              <li key={assertion}>{assertion}</li>
            ))}
          </ul>
        </SheetSection>
      ) : null}
      <SheetSection
        action={
          dependents > 0 ? (
            <span className="text-secondary text-xs tabular-nums">{dependents} 处引用</span>
          ) : null
        }
        title="上下游"
      >
        <LineageGraph
          {...lineage}
          onOpen={(node) => {
            const { kind, id: target } = node.target;
            if (kind === "board") navigation.openBoard(target);
            else open({ kind, id: target, title: node.title });
          }}
        />
      </SheetSection>
    </PageBody>
  );
}

const NO_SOURCES: readonly WorkspaceSource[] = [];
