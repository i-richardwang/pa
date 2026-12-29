import { directReadOf, periodText, referenceVersion } from "@pa/kernel/protocol";
import { DefinitionView, RecipeDiffView } from "@pa/result-view";
import type { WorkspaceSource } from "@pa/server/console-protocol";
import { useQuery } from "@tanstack/react-query";
import { PlayIcon, StampIcon } from "lucide-react";
import { type ReactElement, useState } from "react";
import { copyText } from "#/lib/clipboard";
import { TIME_GRAIN_LABELS } from "#/lib/governance";
import { inspectMetricQueryOptions, sessionQueryOptions, workspaceQueryOptions } from "#/queries";
import { useRegisterPageContext } from "#/shared/agent/copilot_context";
import { useMetricVersions } from "#/shared/metric_versions";
import { formatParamDefault } from "#/shared/catalog";
import { Button, MenuItem, MetaList, SheetSection, Tag } from "#/ui/index";
import { assetLink, InlineLink, PageBody, type PageProps } from "./asset_page";
import { CertificationRecordDialog } from "./CertificationRecordDialog";
import { MetricTicket } from "./MetricTicket";
import { QueryState } from "./QueryState";
import { MetricLineage } from "./MetricLineage";
import { type AssetPage, metricSearch } from "./units_model";

const NO_SOURCES: readonly WorkspaceSource[] = [];

/** The sources the numbers come from, each a page of its own, and how recent they are. */
function DataSources({
  ids,
  sources,
  open,
}: {
  ids: readonly string[];
  sources: readonly WorkspaceSource[];
  open: (page: AssetPage) => void;
}): ReactElement | null {
  if (ids.length === 0) return null;
  return (
    <>
      {ids.map((id) => {
        const source = sources.find((item) => item.id === id);
        if (!source)
          return (
            <p className="text-xs text-secondary" key={id}>
              来源信息不可用，截止时间未知
            </p>
          );
        return (
          <div
            key={id}
            className="flex flex-wrap items-baseline justify-between gap-x-3 text-caption leading-5"
          >
            <InlineLink onClick={() => open({ kind: "source", id, title: source.title })}>
              {source.title}
            </InlineLink>
            <span className="text-secondary tabular-nums">
              {[
                TIME_GRAIN_LABELS[source.time_grain],
                source.watermark ? `截至${periodText(source.watermark)}` : "截止时间未知",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        );
      })}
    </>
  );
}

/** One metric in full, from what it means to what is built on it. */
export function MetricPage({
  inlineTitle,
  id,
  version,
  open,
  navigation,
}: PageProps): ReactElement {
  const query = useQuery(inspectMetricQueryOptions(id, version));
  const admin = useQuery(sessionQueryOptions).data?.principal?.role === "admin";
  const [showGroups, setShowGroups] = useState(false);
  const [recordOpen, setRecordOpen] = useState(false);
  const workspace = useQuery(workspaceQueryOptions);
  const d = query.error ? undefined : query.data;
  const sources = workspace.data?.sources ?? NO_SOURCES;
  const metric = d?.metric;
  const versions = useMetricVersions(
    d ? [id, ...d.calls.map((call) => call.unit_id), ...d.downstream.map((unit) => unit.id)] : [],
  );
  const newest = versions?.get(id);
  const superseded = metric && newest && newest !== metric.version;
  // A versioned directory entry already identifies the visible preview while its recipe loads.
  const reading =
    metric ??
    (query.isPending && inlineTitle && version ? { title: inlineTitle, version } : undefined);
  useRegisterPageContext(
    reading && {
      label: `指标「${reading.title}」`,
      unit_id: id,
      unit_version: reading.version,
    },
  );
  if (!d || !metric)
    return (
      <PageBody>
        {inlineTitle && <h2>{inlineTitle}</h2>}
        <QueryState query={query} />
      </PageBody>
    );

  const openMetric = (ref: { id: string; version?: string; title?: string }) =>
    open({
      kind: "metric",
      id: ref.id,
      version: ref.version,
      title: ref.title ?? d.calls.find((call) => call.unit_id === ref.id)?.title ?? "引用指标",
    });
  const sourceList = d.sources.length ? (
    workspace.error || workspace.isPending ? (
      <QueryState query={workspace} />
    ) : (
      <DataSources ids={d.sources} open={open} sources={sources} />
    )
  ) : null;
  const parent = d.derived_from;
  const directRead = directReadOf(d.reading, d.recipe.primary_measure);
  const shownRead =
    inlineTitle && !workspace.error && d.sources.length === 1 && directRead?.source === d.sources[0]
      ? directRead
      : undefined;
  const groups = d.dimensions.filter((item) => item.groupable).map((item) => item.title);
  const showRecord = admin && metric.status === "certified";

  return (
    <PageBody
      actions={
        <Button icon={<PlayIcon />} onClick={() => navigation.runUnit(metric)} variant="primary">
          {superseded ? "查看最新版数据" : "查看数据"}
        </Button>
      }
      link={assetLink("/units", metricSearch(metric))}
      menu={
        showRecord && (
          <MenuItem onClick={() => setRecordOpen(true)} icon={<StampIcon />}>
            查看认证记录
          </MenuItem>
        )
      }
    >
      {inlineTitle && <MetricTicket inspection={d} sources={sourceList} />}
      {(!inlineTitle && metric.description) || parent || superseded ? (
        <SheetSection>
          {!inlineTitle && metric.description ? (
            <p className="text-pretty text-primary text-body">{metric.description}</p>
          ) : null}
          {parent ? (
            <p className="text-secondary text-xs">
              基于「<InlineLink onClick={() => openMetric(parent)}>{parent.title}</InlineLink>」派生
            </p>
          ) : null}
          {superseded ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Tag>历史版本 v{metric.version}</Tag>
            </div>
          ) : null}
        </SheetSection>
      ) : null}
      {d.diff && d.diff.equivalence !== "identical" ? (
        <SheetSection title="与原指标的差异">
          <RecipeDiffView diff={d.diff} onOpenMetric={openMetric} reading={d.reading} />
        </SheetSection>
      ) : null}
      <SheetSection
        title="计算方式"
        action={
          !inlineTitle && metric.domain ? (
            <span className="text-caption text-ink-2">{metric.domain}</span>
          ) : undefined
        }
      >
        {d.fixed_dimensions?.length ? (
          <p className="text-secondary text-sm">
            按{d.fixed_dimensions.map((item) => item.title).join(" × ")}分别计算
          </p>
        ) : null}
        <DefinitionView
          summarized={!!inlineTitle}
          shownRead={shownRead}
          currentVersions={versions}
          copyText={copyText}
          diff={d.diff}
          onOpenMetric={openMetric}
          reading={d.reading}
          recipe={d.recipe}
          sql={d.sql}
          title={metric.title}
        />
        {groups.length ? (
          <div className="space-y-1">
            <Button
              size="xs"
              variant="tertiary-subtle"
              className="-ml-2"
              aria-expanded={showGroups}
              onClick={() => setShowGroups((value) => !value)}
            >
              {showGroups ? "收起可选分组" : `查看可选分组（${groups.length}）`}
            </Button>
            {showGroups ? <p className="text-caption leading-5">{groups.join("、")}</p> : null}
          </div>
        ) : (
          <p className="text-caption text-secondary">当前不可添加分组</p>
        )}
      </SheetSection>
      {metric.params.length > 0 ? (
        <SheetSection title="计算参数">
          <MetaList
            items={metric.params.map((param) => ({
              label: param.title,
              value: formatParamDefault(param),
            }))}
          />
        </SheetSection>
      ) : null}
      {!inlineTitle && sourceList ? (
        <SheetSection title="数据与时间">{sourceList}</SheetSection>
      ) : null}
      <MetricLineage
        inspection={d}
        versions={versions}
        sources={workspace.error ? NO_SOURCES : sources}
        open={open}
        openBoard={navigation.openBoard}
      />
      {showRecord ? (
        <CertificationRecordDialog
          open={recordOpen}
          close={() => setRecordOpen(false)}
          id={id}
          params={metric.params}
          reading={d.reading}
          title={[metric.title, versions && referenceVersion(metric.version, newest)]
            .filter(Boolean)
            .join(" ")}
          version={metric.version}
        />
      ) : null}
    </PageBody>
  );
}
